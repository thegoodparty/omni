import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common'
import {
  differenceInHours,
  formatISO,
  isAfter,
  isValid,
  parseISO,
  startOfHour,
  subMinutes,
} from 'date-fns'
import {
  AgentRunStatus,
  Campaign,
  ExperimentRun,
  ExperimentRunStatus,
  OfficeLevel,
  Prisma,
  TcrCompliance,
  TcrComplianceStatus,
  User,
} from '../../../generated/prisma'
import { ModuleRef } from '@nestjs/core'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { isPrismaError } from 'src/prisma/util/prismaErrors.util'
import {
  findComplianceRun,
  findLaterFinishedComplianceRun,
} from '@/shared/util/complianceRuns.util'
import { JobsService } from '@/jobs/jobs.service'
import {
  getUserFullName,
  isInternalUser,
  isTestUser,
} from '../../../users/util/users.util'
import {
  getMidnightForDate,
  parseIsoDateAsUTC,
} from '../../../shared/util/date.util'
import {
  SMS_COMPLIANCE_CUTOFF_ERROR_CODE,
  SMS_CUTOFF_LEAD_DAYS,
  smsComplianceWindow,
} from '../../util/eligibility.util'
import {
  BrandApprovalResult,
  PeerlyCvVerificationStatus,
  PeerlyIdentityProfile,
  PeerlyIdentityProfileResponseBody,
  PeerlyIdentityUseCase,
} from '../../../vendors/peerly/peerly.types'
import {
  PEERLY_PROFILE_STATUS_PENDING,
  PEERLY_USECASE,
} from '../../../vendors/peerly/services/peerly.const'
import { PeerlyIdentityService } from '../../../vendors/peerly/services/peerlyIdentity.service'
import {
  WebsitesService,
  wouldBePublishableAfterFallbacks,
} from '../../../websites/services/websites.service'
import {
  CreateAgenticTcrCompliancePayload,
  CreateTcrCompliancePayload,
} from '../campaignTcrCompliance.types'
import { CampaignsService } from '../../services/campaigns.service'
import type { CampaignWith } from '../../campaigns.types'
import { CrmCampaignsService } from '../../services/crmCampaigns.service'
import { ComplianceStateService } from './complianceState.service'
import { submitToPeerlyFilingSchema } from '../schemas/submitToPeerlyDto.schema'
import {
  FEC_COMMITTEE_ID_PATTERN,
  formatManualFilingAddress,
  ManualFilingAddress,
} from '../schemas/tcrComplianceBase.schema'
import {
  ComplianceStage,
  MIN_BIO_LENGTH,
  SmsComplianceWindow,
  SubmitToPeerlyOutput,
} from '@goodparty_org/contracts'
import { DerivedPinDelivery } from '../../../vendors/peerly/utils/peerlyPinDelivery.util'
import { isGenericComplianceContent } from '../../../websites/util/genericContent.util'
import { AnalyticsService } from 'src/analytics/analytics.service'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { ExperimentRunsService } from '../../../agentExperiments/services/experimentRuns.service'
import type { AgentsService } from '../../../agents/agents.service'
import {
  PeerlyBillingException,
  PEERLY_NO_PAYMENT_METHOD_MESSAGE,
} from '../../../vendors/peerly/utils/peerlyBillingError.util'
import { PeerlyCvRejectionException } from '../../../vendors/peerly/utils/peerlyCvRejection.util'
import { CampaignVerifyPinNotIssuedException } from '../utils/campaignVerifyPinNotIssued.util'
import { CvPreSubmissionValidationException } from '../utils/cvPreSubmissionValidation.util'
import { CvPreSubmissionValidationService } from './cvPreSubmissionValidation.service'
import { SlackService } from '../../../vendors/slack/services/slack.service'
import {
  SlackChannel,
  SlackMessageType,
} from '../../../vendors/slack/slackService.types'

const AGENTIC_KICKOFF_STALENESS_MINUTES = 10

// How long one record's usecase submission claim is honored: a profile
// read, a CV token mint and the approve/finalize calls, each with a 10s
// Peerly timeout, with a wide margin. An older claim belongs to a pass that
// died before clearing it.
const USECASE_SUBMIT_CLAIM_TTL_MINUTES = 10

// Pre-Peerly claim TTL: a claim older than this is treated as stale (failed
// without rollback) and re-claimable. Bounds the Peerly call's normal duration
// plus a comfortable margin; tune if Peerly latency drifts.
const PEERLY_SUBMISSION_CLAIM_TTL_MINUTES = 5
const PEERLY_SUBMISSION_IN_PROGRESS =
  'A Peerly submission is in progress. Wait for it to finish or retry after 5 minutes.'

// A deterministic non-2xx (404/403) holds immediately (ENG-10998), but a
// string of transient fetch/LLM blips never resolves on its own either — it
// used to retry indefinitely through the agent's paid resume loop (~$6/
// campaign to the resume cap, Aug 2026 triage). After this many consecutive
// transient outcomes, treat it as a hold instead of another 502.
const CV_VALIDATION_TRANSIENT_HOLD_THRESHOLD = 3

// Agentic dispatch claim TTL: a claim older than this is treated as stale
// (worker crashed between claim and dispatchRun completion) and re-claimable.
// Bounds dispatchRun's normal duration (SQS sendMessage + tcr_compliance write)
// plus a comfortable margin.
const AGENTIC_DISPATCH_CLAIM_TTL_MINUTES = 5

// How long to hold off re-submitting to Peerly after a billing/account failure
// ("No payment method available"). The failure is unrecoverable until Peerly
// fixes billing, so agent-resume / kickoff re-dispatches within this window
// short-circuit instead of re-hitting Peerly — one alert, no retry storm. After
// it elapses the next attempt probes again (and re-alerts if still failing), so
// registrations resume automatically once billing clears.
export const PEERLY_BILLING_BLOCK_COOLDOWN_MINUTES = 6 * 60

// The experiment id and gp-api agent name for the agentic compliance flow: one
// string addresses a run of it on either engine, and
// AGENTS_ON_GP_API names it when gp-api's engine runs it
// (deploy/agentsOnGpApi.ts).
const COMPLIANCE_SETUP_EXPERIMENT_TYPE = 'compliance_setup'

const COMPLIANCE_DISPATCH_ELIGIBILITY = {
  campaign: { isPro: true },
  status: TcrComplianceStatus.submitted,
  peerlyIdentityId: null,
  internalTestingAt: null,
  OR: [
    { cvValidationFailedAt: null },
    { cvValidationOverriddenAt: { not: null } },
  ],
} satisfies Prisma.TcrComplianceWhereInput

const kickoffQueueEligibility = (): Prisma.TcrComplianceWhereInput => ({
  ...COMPLIANCE_DISPATCH_ELIGIBILITY,
  kickoffSentAt: null,
  AND: {
    OR: [
      { agenticDispatchAttemptedAt: null },
      {
        agenticDispatchAttemptedAt: {
          lt: subMinutes(new Date(), AGENTIC_DISPATCH_CLAIM_TTL_MINUTES),
        },
      },
    ],
  },
})

const complianceDispatchRefusal = (
  campaign: Campaign,
  record: TcrCompliance,
  allowOwnOutcome = false,
) => {
  if (!campaign.isPro) {
    return 'This campaign is not Pro. Complete payment before starting compliance.'
  }
  if (record.internalTestingAt) {
    return 'Internal testing filings do not start compliance runs.'
  }
  if (allowOwnOutcome) return null
  if (
    record.status === TcrComplianceStatus.rejected ||
    record.status === TcrComplianceStatus.error
  ) {
    return (
      'This campaign has an unresolved CampaignVerify rejection or filing ' +
      'error. Correct the data and follow recover-rejected-10dlc-compliance ' +
      'before retrying.'
    )
  }
  return record.cvValidationFailedAt && !record.cvValidationOverriddenAt
    ? 'Correct the filing link or override the validation hold before retrying.'
    : null
}

// One run's status, flattened from the two engines' vocabularies into the four
// questions this service asks of a run. It lives here while both engines are
// live and goes with the PMF Engine.
const AGENT_RUN_STAGE = {
  [AgentRunStatus.queued]: 'live',
  [AgentRunStatus.running]: 'live',
  [AgentRunStatus.completed]: 'completed',
  [AgentRunStatus.failed]: 'failed',
  [AgentRunStatus.superseded]: 'superseded',
} as const

const PMF_RUN_STAGE = {
  [ExperimentRunStatus.QUEUED]: 'live',
  [ExperimentRunStatus.RUNNING]: 'live',
  // The PMF Engine's resume sweep owns an AWAITING_RESUME run, so it is live:
  // dispatching over it would race the successor that sweep is about to start.
  [ExperimentRunStatus.AWAITING_RESUME]: 'live',
  [ExperimentRunStatus.COMPLETED]: 'completed',
  [ExperimentRunStatus.FAILED]: 'failed',
  [ExperimentRunStatus.SUPERSEDED]: 'superseded',
} as const

// Everything one dispatch needs, resolved by the kickoff handler before either
// engine branch runs.
type ComplianceSetupDispatchTarget = {
  organizationSlug: string
  campaignId: number
  tcrComplianceId: string
  candidateLastName: string
  electionDate: string
  claimTimestamp: Date
} & (
  | { source: 'staff' }
  | {
      source: 'kickoff'
      kickoffSentAt: Date | null
      clerkUserId: string
      candidateFirstName: string
      isRecovery: boolean
    }
)

type StaffComplianceRetry =
  | { runId: string }
  | { historicalRun: { createdAt: Date } }

export type ComplianceSetupRunRef = {
  runId: string
  engine: 'gp_api' | 'pmf'
  stage: 'live' | 'completed' | 'failed' | 'superseded'
  // Absent on the by-id read: it answers what a known run is doing, not which
  // of two runs is newer.
  createdAt?: Date
}

const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/

const manualFilingAddressColumns = (
  manualAddress: ManualFilingAddress | undefined,
) =>
  manualAddress
    ? {
        filingAddressLine1: manualAddress.addressLine1,
        filingAddressLine2: manualAddress.addressLine2 ?? null,
        filingCity: manualAddress.city,
        filingState: manualAddress.state,
        filingZip: manualAddress.zip,
      }
    : {}

const INTERNAL_TESTING_CV_TOKEN = 'non-prod-bypass-cv-token'

// Filler for the NOT NULL business columns on an internal-testing approval
// row — the row never reaches Peerly (no identity is ever minted for it), so
// these values are display-only.
const INTERNAL_TESTING_PLACEHOLDER = 'internal-testing'

export const smsComplianceCutoffException = () =>
  new ConflictException({
    message:
      'Texting setup is closed for this campaign. It closes ' +
      `${SMS_CUTOFF_LEAD_DAYS} days before the general election, so ` +
      'verification could not finish in time.',
    errorCode: SMS_COMPLIANCE_CUTOFF_ERROR_CODE,
  })

export class ComplianceSubmissionInProgressException extends ConflictException {}

export class IncompleteComplianceProfileException extends BadRequestException {}

type PeerlySubmissionResult = {
  peerlyIdentityId: string
  peerlyIdentityProfileLink: string | null
  peerly10DLCBrandSubmissionKey: string | null
  cvVerificationId: string | null
}

@Injectable()
export class CampaignTcrComplianceService extends createPrismaBase(
  MODELS.TcrCompliance,
) {
  constructor(
    private readonly peerlyIdentityService: PeerlyIdentityService,
    private readonly websitesService: WebsitesService,
    private readonly campaignsService: CampaignsService,
    private readonly crmCampaignsService: CrmCampaignsService,
    private readonly complianceStateService: ComplianceStateService,
    private readonly jobs: JobsService,
    private readonly experimentRunsService: ExperimentRunsService,
    private readonly analytics: AnalyticsService,
    private readonly cvPreSubmissionValidation: CvPreSubmissionValidationService,
    private readonly slack: SlackService,
    private readonly moduleRef: ModuleRef,
  ) {
    super()
  }

  // The tcrStrandedKickoffSweep schedule's worker (src/jobs/jobs.registry.ts).
  async sweepStrandedAgenticKickoffs() {
    const cutoff = subMinutes(new Date(), AGENTIC_KICKOFF_STALENESS_MINUTES)
    const stranded = await this.model.findMany({
      where: {
        ...kickoffQueueEligibility(),
        createdAt: { lt: cutoff },
      },
      include: {
        campaign: {
          include: {
            user: true,
            campaignPositions: { include: { topIssue: true } },
          },
        },
      },
    })

    if (!stranded.length) {
      return
    }

    // Split deferred records (profile can't pass the publish gate — see
    // claimAndEnqueueKickoff) from genuinely stranded ones. Deferred records
    // are skipped every cycle at no cost; the moment the candidate completes
    // their profile the next sweep dispatches automatically, which is the
    // deferral loop's self-heal path.
    const dispatchable: {
      record: (typeof stranded)[number]
      clerkUserId: string
    }[] = []
    for (const record of stranded) {
      const user = record.campaign?.user
      if (!user?.clerkId) {
        this.logger.error(
          { tcrComplianceId: record.id, campaignId: record.campaignId },
          '[TCR Compliance] Stranded agentic record has no Clerk user; skipping',
        )
        continue
      }
      const { smsCompliance } = smsComplianceWindow({
        electionDate: record.campaign.details?.electionDate,
        tcrCompliance: record,
        now: new Date(),
      })
      if (smsCompliance === SmsComplianceWindow.closed) {
        this.logger.debug(
          { tcrComplianceId: record.id, campaignId: record.campaignId },
          '[TCR Compliance] Stranded agentic record is past the SMS ' +
            'compliance cutoff; skipping',
        )
        continue
      }
      let content: PrismaJson.WebsiteContent | null
      try {
        content = await this.websitesService.getContentForCampaign(
          record.campaignId,
        )
      } catch (err) {
        // Isolate per record (matching the other sweeps): one record's fetch
        // failure must not abandon the rest of this tick's candidates.
        this.logger.error(
          { err, tcrComplianceId: record.id, campaignId: record.campaignId },
          '[TCR Compliance] Failed to fetch website content for stranded ' +
            'record; skipping',
        )
        continue
      }
      if (!wouldBePublishableAfterFallbacks(content, user, record.campaign)) {
        continue
      }
      dispatchable.push({ record, clerkUserId: user.clerkId })
    }

    if (!dispatchable.length) {
      return
    }

    this.logger.warn(
      { count: dispatchable.length, cutoff: cutoff.toISOString() },
      `[TCR Compliance] Sweeping ${dispatchable.length} stranded agentic kickoff(s)`,
    )

    // A failed write fails the run, and its retry skips the records already
    // sent: their kickoffSentAt is set. The claim is the same compare-and-set
    // as claimAndEnqueueKickoff's, since a payment webhook or an overlapping
    // run may have claimed the record since the read above.
    for (const { record, clerkUserId } of dispatchable) {
      await this.client.$transaction(async (tx) => {
        const claim = await tx.tcrCompliance.updateMany({
          where: { ...kickoffQueueEligibility(), id: record.id },
          data: { kickoffSentAt: new Date() },
        })
        if (claim.count === 0) return
        await this.jobs.send(
          'agenticComplianceKickoff',
          {
            campaignId: record.campaignId,
            tcrComplianceId: record.id,
            clerkUserId,
          },
          { group: String(record.campaignId), tx },
        )
      })
    }
  }

  // The POLITICAL usecase is what finalizes a TCR registration, and it is only
  // submitted by approve10DLCBrand — which today fires solely from the in-app
  // PIN flow (submit-cv-pin). When that flow's approve step throws after the
  // candidate has verified their PIN, the usecase is never submitted and the
  // identity strands "loading" in Peerly. This sweep heals those records by
  // submitting the usecase for any record whose Campaign Verify is VERIFIED.
  // It deliberately does NOT act on APPROVED: that status can precede the
  // candidate's PIN entry, so advancing it would skip them past the PIN screen
  // (submitUsecaseIfVerified). Only `submitted` records are candidates —
  // `pending` means the usecase was already submitted (status advances after
  // approve).
  // Filters on the persisted peerlyCvStatus (stamped by the CV status scan
  // and the PIN-entry path) instead of a per-record retrieve_cv read — the
  // sweep used to poll Peerly for every submitted record hourly, which is
  // what Peerly's rate-limit complaint was about (2026-08-17). VERIFIED is
  // the only status that warrants auto-submitting the usecase: the candidate
  // proved control via PIN, so this just finishes a flow whose approve step
  // threw. APPROVED is NOT a completion signal — CV can reach it before the
  // candidate enters their PIN, so acting on it would skip the PIN screen.
  // The tcrUnsubmittedUsecaseSweep schedule's worker; the test-fixtures
  // run-job path is the only other caller. Two passes over one record would
  // both mint a CV token and both approve, which double-finalizes the 10DLC
  // brand and strands the identity in the MNO queue for manual vendor
  // cleanup. Schedule runs can still overlap (a retry starts while a timed
  // out or shut-down attempt is still in a Peerly call), so each record is
  // submitted under a per-record claim (usecaseSubmitClaimedAt): a pass that
  // finds it held skips the record, and one that takes it re-reads the
  // status first. On `signal` (shutdown or the timeout) the pass throws
  // before claiming the next record, so a deploy requeues it holding no
  // claim, rather than being killed mid-record with one.
  async runUnsubmittedUsecaseSweep(signal?: AbortSignal) {
    const candidates = await this.model.findMany({
      where: {
        status: TcrComplianceStatus.submitted,
        peerlyIdentityId: { not: null },
        peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        internalTestingAt: null,
      },
    })

    for (const record of candidates) {
      signal?.throwIfAborted()
      // Claimed in its own committed write before any Peerly call, so no
      // connection or transaction is held open across them, and cleared
      // after, scoped to this pass's stamp.
      const claimedAt = new Date()
      const claim = await this.model.updateMany({
        where: {
          id: record.id,
          status: TcrComplianceStatus.submitted,
          OR: [
            { usecaseSubmitClaimedAt: null },
            {
              usecaseSubmitClaimedAt: {
                lt: subMinutes(claimedAt, USECASE_SUBMIT_CLAIM_TTL_MINUTES),
              },
            },
          ],
        },
        data: { usecaseSubmitClaimedAt: claimedAt },
      })
      if (claim.count === 0) {
        this.logger.info(
          { tcrComplianceId: record.id },
          '[TCR Compliance] Usecase submission already in progress; skipping',
        )
        continue
      }
      try {
        // Re-read after the claim: a pass that finished since the read above
        // has moved the record off `submitted`.
        const current = await this.model.findUnique({
          where: { id: record.id },
        })
        if (current?.status === TcrComplianceStatus.submitted) {
          await this.submitUsecaseIfVerified(current)
        }
      } catch (err) {
        this.logger.error(
          { err, tcrComplianceId: record.id },
          '[TCR Compliance] Failed to submit usecase for verified record',
        )
      } finally {
        await this.model.updateMany({
          where: { id: record.id, usecaseSubmitClaimedAt: claimedAt },
          data: { usecaseSubmitClaimedAt: null },
        })
      }
    }
  }

  // The tcrComplianceStatusCheck job's worker (fanOutStatusChecks sends one
  // per `pending` record). Also called synchronously by the test-fixtures
  // registration seed. A record that is gone or has no identity has nothing
  // to check, so the job completes; a Peerly failure throws and retries.
  async checkUsecaseActivation(tcrComplianceId: string): Promise<void> {
    const record = await this.model.findUnique({
      include: { campaign: true },
      where: { id: tcrComplianceId },
    })
    if (!record) {
      this.logger.info(
        { tcrComplianceId },
        'TCR compliance record is gone; nothing to check',
      )
      return
    }
    const { peerlyIdentityId } = record
    if (!peerlyIdentityId) {
      this.logger.error(
        { tcrComplianceId },
        'No peerlyIdentityId found on TcrCompliance provided, skipping:',
      )
      return
    }
    const { userId } = record.campaign

    // A `pending` record's CV is VERIFIED by definition (the usecase was
    // submitted post-PIN), so the persisted mirror the CV status scan and
    // PIN-entry path stamp is authoritative here — this used to be a live
    // retrieve_cv read, part of the call volume Peerly flagged (2026-08-17).
    const cvTokenStatus = record.peerlyCvStatus

    cvTokenStatus &&
      (await this.analytics.track(
        userId,
        EVENTS.Outreach.CampaignVerifyTokenStatusUpdate,
        {
          cvTokenStatus,
        },
      ))

    const registrationStatus =
      await this.checkTcrRegistrationStatus(peerlyIdentityId)

    if (!registrationStatus) {
      this.logger.debug(
        { tcrComplianceId },
        'TCR Registration is not active at this time:',
      )
      return
    }

    this.logger.debug(
      `TCR Registration is active, updating TCR compliance w/ identity ID ${peerlyIdentityId} status to approved`,
    )

    // Atomic status-guarded claim (not a plain update): fanOutStatusChecks
    // re-queries every `pending` record and sends this job twice daily, so a
    // backlog or a retry can land two of these jobs for the same record while
    // it's still `pending`. Without a
    // claim, both would pass the registrationStatus check above and both
    // would fire the events below — a real double-send, not a theoretical
    // race. Only the caller that actually transitions the status fires them.
    const transitionClaim = await this.model.updateMany({
      where: {
        peerlyIdentityId,
        status: { not: TcrComplianceStatus.approved },
      },
      data: {
        status: TcrComplianceStatus.approved,
      },
    })

    if (transitionClaim.count === 0) {
      return
    }

    try {
      await this.analytics.track(userId, EVENTS.Outreach.ComplianceCompleted)
      await this.analytics.identify(userId, {
        '10DLC_compliant': true,
      })
    } catch (analyticsError) {
      this.logger.error(
        { analyticsError, tcrComplianceId },
        'Failed to track analytics for TCR compliance',
      )
    }
  }

  private async submitUsecaseIfVerified(tcrCompliance: TcrCompliance) {
    const { peerlyIdentityId } = tcrCompliance
    if (!peerlyIdentityId) {
      return
    }

    const campaign = await this.campaignsService.findUnique({
      where: { id: tcrCompliance.campaignId },
    })
    if (!campaign) {
      return
    }

    // Idempotency guard. approve10DLCBrand advances the Peerly profile from
    // `pending` to `waiting_to_finalize` (then `finalized`), so a non-`pending`
    // profile already has its usecase submitted. get_usecases can't serve as
    // this guard — it stays empty until `finalized`, so it would let an
    // in-flight (`waiting_to_finalize`) record be re-submitted.
    let profileResponse: PeerlyIdentityProfileResponseBody | null
    try {
      // This is a background sweep with no human waiting, so a transient Peerly
      // read failure must not page the 10DLC Slack channel (it logs + throws
      // below, and the next sweep retries).
      profileResponse = await this.peerlyIdentityService.getIdentityProfile(
        peerlyIdentityId,
        campaign,
        { suppressSlackAlert: true },
      )
    } catch (err) {
      // A deleted/orphaned Peerly identity 404s here; skip rather than letting
      // it propagate and have the sweep re-select it every tick.
      if (err instanceof NotFoundException) {
        return
      }
      throw err
    }
    if (profileResponse?.profile?.status !== PEERLY_PROFILE_STATUS_PENDING) {
      return
    }

    const campaignVerifyToken =
      await this.peerlyIdentityService.createCampaignVerifyToken(
        peerlyIdentityId,
        campaign,
      )
    if (!campaignVerifyToken) {
      return
    }

    // On approve failure, mark the record `error` so the sweep's `submitted`
    // filter stops re-selecting it every hour (each retry re-fires the
    // bot10DlcCompliance alert from handleApiError). `error` is retryable — a
    // re-submit through createAgentic resets it.
    let approveResult: BrandApprovalResult | undefined
    try {
      approveResult = await this.submitCampaignVerifyToken(
        tcrCompliance,
        campaignVerifyToken,
      )
    } catch (err) {
      await this.model.update({
        where: { id: tcrCompliance.id },
        data: { status: TcrComplianceStatus.error },
      })
      throw err
    }

    // submitCampaignVerifyToken returns undefined in non-prod (it short-circuits
    // the Peerly approve). Only advance status when the usecase was actually
    // submitted, so a non-prod record isn't promoted to `pending` (and then
    // swept by fanOutStatusChecks) for a usecase that doesn't exist.
    if (approveResult === undefined) {
      return
    }

    await this.model.update({
      where: { id: tcrCompliance.id },
      data: { status: TcrComplianceStatus.pending },
    })
  }

  // Act on a CV observation the twice-daily status scan already fetched
  // (cvStatusPoll.service.ts) — this method makes no Peerly call of its own.
  // It detects that Peerly sent the candidate's CampaignVerify PIN, records
  // the channel + destination, and fires the "PIN Sent" Segment event once so
  // HubSpot can stamp the company and nudge the candidate; the same
  // observation detects a CV that flipped to REJECTED/WITHDRAWN after
  // submission. Replaced the hourly sweepPinDeliveryDetection, whose
  // per-record retrieve_cv reads were the bulk of the call volume Peerly
  // flagged (2026-08-17).
  async applyCvDetection(
    tcrCompliance: TcrCompliance,
    campaign: Campaign & { user: User | null },
    details: {
      status: PeerlyCvVerificationStatus | null
      pinDelivery: DerivedPinDelivery | null
    },
  ) {
    const { peerlyIdentityId } = tcrCompliance
    if (!peerlyIdentityId || !campaign.user) {
      return
    }
    const { user } = campaign

    const { status: cvStatus, pinDelivery } = details

    // A CV that flipped to REJECTED or WITHDRAWN after submission never gets
    // a PIN, so without this the record would sit in the sweep set forever
    // (TcrComplianceStatus has no withdrawn value; rejected is the terminal
    // mapping and keeps the record retryable via createAgentic). Persist via
    // an atomic transition claim so the rejection event fires once; the DB
    // write is the source of truth and the event is best-effort — a lost
    // event still surfaces via the nightly 10DLC report's rejected section.
    if (
      cvStatus === PeerlyCvVerificationStatus.REJECTED ||
      cvStatus === PeerlyCvVerificationStatus.WITHDRAWN
    ) {
      const rejectedClaim = await this.model.updateMany({
        where: {
          id: tcrCompliance.id,
          status: { not: TcrComplianceStatus.rejected },
        },
        data: { status: TcrComplianceStatus.rejected },
      })
      if (rejectedClaim.count > 0) {
        void this.analytics
          .track(user.id, EVENTS.Outreach.ComplianceRejected, {
            rejection_source: 'cv_status_check',
            peerly_identity_id: peerlyIdentityId,
            ...(campaign.data.hubspotId
              ? { company_hubspot_id: campaign.data.hubspotId }
              : {}),
          })
          .catch(() => undefined)
      }
      return
    }

    // A record whose channel was already recorded has nothing left to detect
    // — but only after the rejection branch above, so a late REJECTED flip on
    // a delivered-PIN record still stamps our terminal status (the scan's
    // poll set is broader than the old sweep's `pinDeliveryMethod IS NULL`
    // filter).
    if (tcrCompliance.pinDeliveryMethod) {
      return
    }

    // Peerly echoes back the verification_method/filing_email we ourselves
    // send in submit_cv from day one, so their presence does not mean a PIN
    // went out. Only APPROVED (PIN issued) and VERIFIED (PIN consumed) prove
    // delivery; REQUESTED/IN_REVIEW stay in the sweep set for a later pass
    // (ENG-10785 — false "PIN Sent" nudges for in-review CVs).
    if (
      cvStatus !== PeerlyCvVerificationStatus.APPROVED &&
      cvStatus !== PeerlyCvVerificationStatus.VERIFIED
    ) {
      return
    }

    // No method yet = PIN not sent (or an unrecognized channel we don't
    // surface) — leave the record for a later sweep.
    if (!pinDelivery) {
      return
    }

    // Once-only claim: only the caller that flips pinSentDetectedAt from null
    // persists and fires the event, so a re-run or a concurrent sweep can't
    // double-record or double-fire.
    const claimTimestamp = new Date()
    const claim = await this.model.updateMany({
      where: { id: tcrCompliance.id, pinSentDetectedAt: null },
      data: {
        pinDeliveryMethod: pinDelivery.method,
        pinDeliveryDestination: pinDelivery.destination,
        pinSentDetectedAt: claimTimestamp,
      },
    })
    if (claim.count === 0) {
      return
    }

    try {
      await this.firePinSentEvent(user, campaign, pinDelivery, {
        peerlyIdentityId,
        pinSentAt: claimTimestamp,
      })
    } catch (err) {
      // The event is the whole point of the detection — if it fails, roll back
      // our claim (scoped to the exact timestamp we wrote, so a concurrent
      // re-claimant's live claim isn't disturbed) so the next sweep retries
      // rather than silently dropping the nudge. Guard the rollback itself: if
      // it throws, its error must not mask the original (nor leave the record
      // claimed-but-never-fired and thus permanently excluded by the sweep's
      // `pinDeliveryMethod IS NULL` filter) — mirrors submitToPeerlyForAgent.
      try {
        await this.model.updateMany({
          where: { id: tcrCompliance.id, pinSentDetectedAt: claimTimestamp },
          data: {
            pinDeliveryMethod: null,
            pinDeliveryDestination: null,
            pinSentDetectedAt: null,
          },
        })
      } catch (rollbackErr) {
        this.logger.error(
          { rollbackErr, tcrComplianceId: tcrCompliance.id },
          '[TCR Compliance] Failed to roll back PIN-delivery claim; ' +
            'record may be stuck with no PIN Sent event fired',
        )
      }
      throw err
    }

    // Stamp the delivery details onto the HubSpot company directly (via the
    // company sync, which now carries the n10_dlc_pin_* fields). The
    // Segment -> HubSpot event-property path silently drops properties that
    // are missing from the destination's mapping, so the company sync is the
    // guaranteed carrier; the event remains the workflow trigger.
    try {
      await this.crmCampaignsService.trackCampaign(campaign.id)
    } catch (err) {
      this.logger.error(
        { err, campaignId: campaign.id },
        '[TCR Compliance] CRM company sync failed after PIN Sent event; ' +
          'next full sync will carry the PIN delivery fields',
      )
    }
  }

  private async firePinSentEvent(
    user: User,
    campaign: Campaign,
    pinDelivery: DerivedPinDelivery,
    context: { peerlyIdentityId: string; pinSentAt: Date },
  ) {
    // The destination rides along so the HubSpot nudge can name the actual
    // inbox/number CV delivered to — often a treasurer's contact from the
    // state filing, not the candidate's own. Same sensitivity class as the
    // filing email/phone we already sync to HubSpot company properties. The
    // candidate-facing API still masks it (see complianceState.service).
    await this.analytics.track(user.id, EVENTS.Outreach.CompliancePinSent, {
      peerly_identity_id: context.peerlyIdentityId,
      pin_delivery_method: pinDelivery.method,
      pin_delivery_destination: pinDelivery.destination,
      pin_sent_at: formatISO(context.pinSentAt),
      ...(campaign.data.hubspotId
        ? { company_hubspot_id: campaign.data.hubspotId }
        : {}),
    })
  }

  // The tcrComplianceStatusSweep schedule's worker. The key pins each job to
  // its record and this hour, so a retried run sends nothing new while the
  // first run's jobs are still queued.
  async fanOutStatusChecks(): Promise<void> {
    const pending = await this.model.findMany({
      where: {
        status: TcrComplianceStatus.pending,
        internalTestingAt: null,
      },
      select: { id: true },
    })
    const hour = startOfHour(new Date()).toISOString()
    await this.jobs.sendMany(
      'tcrComplianceStatusCheck',
      pending.map(({ id }) => ({
        data: { tcrComplianceId: id },
        key: `${id}:${hour}`,
      })),
    )
    this.logger.info(
      { records: pending.length },
      'TCR compliance status checks fanned out',
    )
  }

  async fetchByCampaignId(campaignId: number) {
    return this.model.findUnique({
      where: { campaignId },
    })
  }

  // Admin-granted "treat as 10DLC approved" for internal accounts: status is
  // approved so every UI gate passes, but no Peerly identity ever exists, so
  // the P2P send gate (requirePeerlyIdentityId) keeps real sends blocked.
  async grantInternalTestingApproval(user: User, campaign: Campaign) {
    if (!isInternalUser({ email: user.email })) {
      throw new BadRequestException(
        'Internal testing approval is limited to internal GoodParty accounts',
      )
    }

    const existing = await this.fetchByCampaignId(campaign.id)
    if (existing?.internalTestingAt) {
      return existing
    }
    if (existing) {
      throw new ConflictException(
        'Campaign already has a real TCR compliance record',
      )
    }

    try {
      const now = new Date()
      return await this.model.create({
        data: {
          campaignId: campaign.id,
          status: TcrComplianceStatus.approved,
          internalTestingAt: now,
          ein: INTERNAL_TESTING_PLACEHOLDER,
          postalAddress: INTERNAL_TESTING_PLACEHOLDER,
          committeeName: INTERNAL_TESTING_PLACEHOLDER,
          websiteDomain: INTERNAL_TESTING_PLACEHOLDER,
          filingUrl: INTERNAL_TESTING_PLACEHOLDER,
          phone: INTERNAL_TESTING_PLACEHOLDER,
          email: user.email,
          officeLevel: OfficeLevel.local,
        },
      })
    } catch (err) {
      // Concurrent grants can both pass the pre-check; the loser's create
      // hits the campaignId unique constraint. Resolve the race the same way
      // the pre-check would have: idempotent for a marker row, 409 for a
      // real compliance record that landed in between.
      if (isPrismaError(err, 'P2002')) {
        const raced = await this.fetchByCampaignId(campaign.id)
        if (raced?.internalTestingAt) {
          return raced
        }
        if (raced) {
          throw new ConflictException(
            'Campaign already has a real TCR compliance record',
          )
        }
        // Row vanished between the P2002 and this re-read (concurrent
        // revoke deleted the racing winner's row); surface a clean error.
        throw new ConflictException(
          'Internal testing approval was concurrently granted and ' +
            'revoked; please retry',
        )
      }
      throw err
    }
  }

  async revokeInternalTestingApproval(campaignId: number) {
    const existing = await this.fetchByCampaignId(campaignId)
    if (!existing) {
      return
    }
    if (!existing.internalTestingAt) {
      throw new ConflictException(
        'Campaign has a real TCR compliance record; refusing to delete it',
      )
    }
    // deleteMany so a concurrent revoke that already removed the row no-ops
    // instead of throwing P2025 — revoke is idempotent.
    await this.model.deleteMany({ where: { id: existing.id } })
  }

  // Admin override for a held pre-submission validation failure (ENG-10965):
  // lets a staff member let the submission proceed despite an unresolved
  // failed verdict (e.g. a filing page CampaignVerify itself can reach even
  // though the LLM couldn't confirm it). assertCvPreSubmissionValid checks
  // this before the held-failure short-circuit, so it fully bypasses the
  // gate on every subsequent submission attempt.
  //
  // Must also clear the hold columns in this same write (ENG-11000): the
  // pre-Peerly submission claim's WHERE unconditionally requires
  // cvValidationFailedAt: null (the claim-matrix invariant in this dir's
  // CLAUDE.md — cvValidationFailedAt and peerlyIdentityId can never coexist),
  // so stamping only cvValidationOverriddenAt left the claim unwinnable: the
  // gate passed (override checked first) but the submission claim then
  // matched 0 rows and the claim.count === 0 fallback re-threw the stale
  // stored reasons. Reproduced in prod on campaigns 326653 and 326890.
  async overrideCvValidation(campaignId: number) {
    const existing = await this.fetchByCampaignId(campaignId)
    if (!existing) {
      throw new NotFoundException(
        `TcrCompliance record not found for campaignId=${campaignId}`,
      )
    }
    await this.model.update({
      where: { id: existing.id },
      data: {
        cvValidationOverriddenAt: new Date(),
        cvValidationFailedAt: null,
        cvValidationFailureReasons: [],
        cvValidationTransientCount: 0,
      },
    })
  }

  async resubmitAgenticCompliance(
    campaignId: number,
    retry?: StaffComplianceRetry,
  ) {
    if (retry && 'runId' in retry) {
      const run = await findComplianceRun(this.client, retry.runId)
      if (!run) {
        throw new NotFoundException(`No agent run found with id ${retry.runId}`)
      }
      if (run.engine !== 'gp-api' || run.run.status !== AgentRunStatus.failed) {
        throw new ConflictException(
          'Only failed native compliance runs can be retried here.',
        )
      }
    }
    const record = await this.fetchByCampaignId(campaignId)
    if (!record) {
      if (retry) {
        throw new ConflictException('The compliance filing has been replaced.')
      }
      throw new NotFoundException(
        `TCR Compliance record not found for campaignId=${campaignId}`,
      )
    }
    const dispatch = await this.kickoffComplianceSetup(
      { campaignId, tcrComplianceId: record.id },
      { retry },
    )
    if (!dispatch) {
      throw new ConflictException(
        'No compliance run was queued. Refresh compliance status and try again.',
      )
    }
    return { status: 'queued' as const, runId: dispatch.runId }
  }

  async assertComplianceRunEligible(
    input: {
      campaignId: number
      tcrComplianceId: string
      organizationSlug: string
    },
    { runId, phase }: { runId: string; phase: 'before' | 'after' },
  ): Promise<void> {
    const record = await this.model.findUnique({
      where: { id: input.tcrComplianceId },
      include: { campaign: true },
    })
    if (
      !record ||
      record.campaignId !== input.campaignId ||
      record.campaign.organizationSlug !== input.organizationSlug
    ) {
      throw new ConflictException('The compliance filing has been replaced.')
    }
    const refusal = complianceDispatchRefusal(
      record.campaign,
      record,
      phase === 'after' && record.agenticRunId === runId,
    )
    if (refusal) throw new ConflictException(refusal)
  }

  async clearFailedUnpaidKickoff(
    input: { campaignId: number; tcrComplianceId: string },
    runId: string,
  ): Promise<void> {
    await this.clearUnpaidKickoff({
      id: input.tcrComplianceId,
      campaignId: input.campaignId,
      agenticRunId: runId,
      kickoffSentAt: { not: null },
    })
  }

  // Staff rename after a committee files an amendment (ENG-11169). The name
  // lives in two copies that must move together: this row (what the SMS
  // "Paid for by" footer, checkSmsStandards, and Peerly submission read) and
  // campaign.details.campaignCommittee (the filing-form prefill). The Peerly
  // brand is deliberately untouched — resubmitting a finalized identity risks
  // re-triggering carrier review, and the brand copy is carrier-facing only.
  async updateCommitteeName(campaignId: number, committeeName: string) {
    const existing = await this.fetchByCampaignId(campaignId)
    if (!existing) {
      throw new NotFoundException(
        `TcrCompliance record not found for campaignId=${campaignId}`,
      )
    }
    return this.client.$transaction(async (tx) => {
      const updated = await tx.tcrCompliance.update({
        where: { id: existing.id },
        data: { committeeName },
      })
      // Same single-statement merge as patchCampaignDetails — campaign JSON
      // columns must never be read-modify-written (src/campaigns/CLAUDE.md);
      // inlined here so the write is bound to this transaction.
      const merged = await tx.$executeRaw`
        UPDATE campaign
        SET details = details ||
              ${JSON.stringify({ campaignCommittee: committeeName })}::jsonb,
            updated_at = NOW()
        WHERE id = ${campaignId}
          AND jsonb_typeof(details) = 'object'
      `
      // The record's campaignId FK proves the campaign exists, so zero rows
      // means a malformed details column; throwing rolls back the rename.
      if (merged === 0) {
        throw new InternalServerErrorException(
          `Campaign ${campaignId} has no details JSON`,
        )
      }
      return updated
    })
  }

  // Staff filing-link correction from gp-admin's hold widget. Refuses once a
  // Peerly identity exists: the URL was already consumed by CampaignVerify,
  // so a local swap would silently never reach them (see "Recovering a
  // rejected record" in this dir's AGENTS.md). A changed URL must clear the
  // hold AND override columns in the same write, exactly like createAgentic's
  // update branch — a bare filingUrl write leaves cvValidationFailedAt set,
  // and the pre-submission gate short-circuits the next run back to FAILED
  // without re-validating (reproduced in prod, 2026-09-30 batch repair).
  async updateFilingUrl(campaignId: number, filingUrl: string) {
    const existing = await this.fetchByCampaignId(campaignId)
    if (!existing) {
      throw new NotFoundException(
        `TcrCompliance record not found for campaignId=${campaignId}`,
      )
    }
    if (existing.peerlyIdentityId) {
      throw new ConflictException(
        'This registration was already submitted to Peerly — a filing ' +
          'link change here would never reach Campaign Verify. Escalate ' +
          'to Peerly instead.',
      )
    }
    const parsed = submitToPeerlyFilingSchema.safeParse({
      filingUrl,
      officeLevel: existing.officeLevel,
      websiteHost: existing.websiteDomain,
    })
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((issue) => issue.message).join(' '),
      )
    }
    return parsed.data.filingUrl === existing.filingUrl
      ? existing
      : this.model.update({
          where: { id: existing.id },
          data: {
            filingUrl: parsed.data.filingUrl,
            cvValidationFailedAt: null,
            cvValidationFailureReasons: [],
            cvValidationOverriddenAt: null,
            cvValidationTransientCount: 0,
          },
        })
  }

  // TODO: Refactor this flow to persist the Peerly Identity ID and other
  //  relevant data in the TCR Compliance record as we go, and then use that to
  //  determine flow progress instead of calling Peerly for everything.
  //  Once we do so, the UI and other consumers that are determining logic flows
  //  based on existence of TcrCompliance records will need to be updated to
  //  reflect this change.
  async create(
    user: User,
    campaign: Campaign,
    tcrComplianceCreatePayload: CreateTcrCompliancePayload,
  ) {
    const { domain } = await this.websitesService.findFirstOrThrow({
      where: {
        campaignId: campaign.id,
      },
      include: {
        domain: true,
      },
    })
    if (!domain) {
      throw new BadRequestException(
        'Campaign must have a domain to create TCR compliance',
      )
    }

    // Pre-submission validation gate (ENG-10965): no TcrCompliance row exists
    // yet on this path, so a failure just 400s synchronously — the candidate
    // corrects the filing details and resubmits, no hold/Slack alert needed.
    const submissionName =
      tcrComplianceCreatePayload.candidateName ?? getUserFullName(user)
    const validationResult = await this.cvPreSubmissionValidation.validate({
      filingUrl: tcrComplianceCreatePayload.filingUrl,
      submissionName,
    })
    if (validationResult.outcome === 'transient') {
      throw new BadGatewayException(
        'CV pre-submission validation is temporarily unavailable; retry shortly',
      )
    }
    if (validationResult.outcome === 'failed') {
      throw new CvPreSubmissionValidationException(validationResult.reasons)
    }

    const peerlyResult = await this.submitToPeerly(
      user,
      campaign,
      tcrComplianceCreatePayload,
      domain.name,
    )

    const { manualAddress, ...persistablePayload } = tcrComplianceCreatePayload
    const newTcrCompliance = {
      ...persistablePayload,
      postalAddress: manualAddress
        ? formatManualFilingAddress(manualAddress)
        : campaign.formattedAddress!,
      ...manualFilingAddressColumns(manualAddress),
      campaignId: campaign.id,
      peerlyIdentityId: peerlyResult.peerlyIdentityId,
      peerlyIdentityProfileLink: peerlyResult.peerlyIdentityProfileLink,
      peerly10DLCBrandSubmissionKey: peerlyResult.peerly10DLCBrandSubmissionKey,
      peerlyCvVerificationId: peerlyResult.cvVerificationId,
    }

    this.logger.debug(
      { newTcrCompliance },
      '[TCR Compliance] Step 5: Creating TCR Compliance record:',
    )

    const createdTcrCompliance = await this.model.create({
      data: newTcrCompliance,
    })

    this.logger.info(
      `[TCR Compliance] Flow completed for campaignId=${campaign.id}, ` +
        `tcrComplianceId=${createdTcrCompliance.id}, ` +
        `peerlyIdentityId=${createdTcrCompliance.peerlyIdentityId}`,
    )

    return createdTcrCompliance
  }

  private async submitToPeerly(
    user: User,
    campaign: Campaign,
    tcrComplianceCreatePayload: CreateTcrCompliancePayload,
    domainName: string,
  ): Promise<PeerlySubmissionResult> {
    const {
      ein,
      filingUrl,
      email,
      phone,
      officeLevel,
      fecCommitteeId,
      committeeType,
      candidateName,
      manualAddress,
    } = tcrComplianceCreatePayload

    // Peerly's identity/brand calls resolve the candidate's postal address
    // from a manually entered structured address or, failing that, from
    // campaign.placeId via Google Places (peerlyIdentity.service
    // getAddressByPlaceId). With neither, that lookup 502s, which the
    // compliance agent treats as transient and retries forever (campaign
    // 325553). A 10DLC brand can't be registered without an address, so fail
    // fast with a non-recoverable 4xx that names the real cause instead.
    if (!manualAddress && !campaign.placeId?.trim()) {
      throw new BadRequestException(
        'Cannot submit TCR registration to Peerly: the campaign has no ' +
          'address on file (no placeId and no manually entered address). ' +
          'The candidate must add their address before TCR registration ' +
          'can proceed.',
      )
    }

    const userFullName = getUserFullName(user)
    const { ballotLevel } = campaign.details as { ballotLevel?: string }

    this.logger.info(
      `[TCR Compliance] Starting registration flow for ` +
        `campaignId=${campaign.id}, userId=${user.id}, ` +
        `userName="${userFullName}", ein=${ein}, ` +
        `ballotLevel=${ballotLevel || 'NOT_SET'}`,
    )

    const tcrIdentityName = this.peerlyIdentityService.getTCRIdentityName(
      userFullName,
      ein,
    )
    this.logger.debug(
      `[TCR Compliance] Step 1: tcrIdentityName => ${tcrIdentityName}`,
    )

    const identities = await this.peerlyIdentityService.getIdentities(campaign)
    const existingIdentity = identities.find(
      (identity) => identity.identity_name === tcrIdentityName,
    )

    if (existingIdentity) {
      this.logger.debug(
        { existingIdentity },
        '[TCR Compliance] Step 1: Existing Identity found, skipping creation:',
      )
    } else {
      this.logger.debug(
        `[TCR Compliance] Step 1: No existing identity found, creating new one`,
      )
    }

    const tcrComplianceIdentity =
      existingIdentity ||
      (await this.peerlyIdentityService.createIdentity(
        tcrIdentityName,
        campaign,
      ))
    if (!tcrComplianceIdentity) {
      throw new BadGatewayException(
        'Peerly did not return an identity after creation',
      )
    }
    const peerlyIdentityId = tcrComplianceIdentity.identity_id

    // Push the Peerly identity id onto the campaign's HubSpot company (via
    // Segment) so Campaign Success can match Peerly's 10DLC Slack
    // notifications, which carry only this id, to the right company record.
    // Only when we just created the identity — an existing-identity pass
    // (idempotent retry or account-level reuse) already emitted this, so
    // re-firing would duplicate the event for the same id. companyHubspotId is
    // where Campaign Success wants peerly_identity_id to land; the contact id
    // already rides along in the event's context traits. Omitted when the
    // company record isn't known yet.
    if (!existingIdentity) {
      void this.analytics
        .track(user.id, EVENTS.Outreach.PeerlyIdentityIdCreated, {
          peerly_identity_id: peerlyIdentityId,
          ...(campaign.data.hubspotId
            ? { company_hubspot_id: campaign.data.hubspotId }
            : {}),
        })
        .catch(() => undefined)
    }

    let existingIdentityProfileResponse: PeerlyIdentityProfileResponseBody | null =
      null
    try {
      existingIdentityProfileResponse =
        await this.peerlyIdentityService.getIdentityProfile(
          peerlyIdentityId,
          campaign,
        )
    } catch (error) {
      if (error instanceof NotFoundException) {
        existingIdentityProfileResponse = null
      } else {
        throw error
      }
    }

    if (existingIdentityProfileResponse) {
      this.logger.debug(
        `[TCR Compliance] Step 2: Existing Identity Profile found, skipping creation`,
      )
    } else {
      this.logger.debug(`[TCR Compliance] Step 2: Submitting Identity Profile`)
    }

    const peerlyIdentityProfileResponse: PeerlyIdentityProfileResponseBody | null =
      existingIdentityProfileResponse ||
      (await this.peerlyIdentityService.submitIdentityProfile(
        peerlyIdentityId,
        campaign,
      )) ||
      null

    const peerlyIdentityProfileLink =
      peerlyIdentityProfileResponse?.link || null

    const identityProfile: PeerlyIdentityProfile | null =
      peerlyIdentityProfileResponse?.profile ?? null

    let peerly10DLCBrandSubmissionKey: string | null = null
    // Apparently, duck-typing whether `vertical` has been set or not, is the
    //  _only_ way to determine whether or not the given Identity has a 10DLC
    //  "brand" submitted for it or not. See Peerly Slack discussion here:
    //  https://goodpartyorg.slack.com/archives/C09H3K02LLV/p1759788426640679
    if (identityProfile?.vertical) {
      this.logger.debug(
        `[TCR Compliance] Step 3: Existing 10DLC Brand derived from ` +
          `IdentityProfile (vertical=${identityProfile.vertical}), ` +
          `skipping creation`,
      )
    } else {
      this.logger.debug(`[TCR Compliance] Step 3: Submitting 10DLC Brand`)
      peerly10DLCBrandSubmissionKey =
        (await this.peerlyIdentityService.submit10DlcBrand(
          peerlyIdentityId,
          tcrComplianceCreatePayload,
          campaign,
          domainName,
        )) || null
    }

    const existingCampaignVerifyRequest =
      await this.peerlyIdentityService.getCampaignVerifyRequest(
        peerlyIdentityId,
        campaign,
      )

    let cvVerificationId: string | null = null
    if (existingCampaignVerifyRequest?.verification_status) {
      this.logger.debug(
        `[TCR Compliance] Step 4: Existing Campaign Verify Request found ` +
          `w/ status ${existingCampaignVerifyRequest.verification_status}, ` +
          `skipping creation`,
      )
    } else {
      this.logger.debug(
        `[TCR Compliance] Step 4: Submitting Campaign Verify Request for ` +
          `campaignId=${campaign.id}`,
      )

      const cvResponse =
        await this.peerlyIdentityService.submitCampaignVerifyRequest(
          {
            ein,
            filingUrl,
            peerlyIdentityId,
            email,
            phone,
            officeLevel,
            fecCommitteeId: fecCommitteeId ?? null,
            committeeType: committeeType,
            candidateName: candidateName ?? null,
            ...manualFilingAddressColumns(manualAddress),
          },
          user,
          campaign,
          domainName,
        )
      cvVerificationId = cvResponse?.verification_id ?? null
      this.logger.info(
        `[TCR Compliance] Step 4 SUCCESS: Campaign Verify Request submitted ` +
          `for campaignId=${campaign.id}`,
      )
    }

    return {
      peerlyIdentityId,
      peerlyIdentityProfileLink,
      peerly10DLCBrandSubmissionKey,
      cvVerificationId,
    }
  }

  // Pre-submission validation gate (ENG-10965): must run before any Peerly
  // CV submission — catches a junk/unacceptable filing URL, a candidate name
  // CampaignVerify can't find on the filing page, or a filing that hasn't
  // commenced, before Peerly ever sees the submission. A held record
  // (cvValidationFailedAt set) short-circuits without re-running the
  // fetch/LLM check — cheap, and keeps the once-only Slack claim honest. An
  // admin override bypasses the gate entirely.
  private async assertCvPreSubmissionValid(
    existing: TcrCompliance,
    user: User,
    campaign: Campaign,
  ): Promise<void> {
    if (existing.cvValidationOverriddenAt) {
      return
    }
    if (existing.cvValidationFailedAt) {
      throw new CvPreSubmissionValidationException(
        existing.cvValidationFailureReasons,
      )
    }

    // Mirrors exactly the fallback submitCampaignVerifyRequest itself uses —
    // the candidate's own name, falling back to the account holder's name for
    // records created before candidateName existed.
    const submissionName = existing.candidateName ?? getUserFullName(user)
    const result = await this.cvPreSubmissionValidation.validate({
      filingUrl: existing.filingUrl,
      submissionName,
    })

    if (result.outcome === 'transient') {
      // A vendor blip is not evidence of a bad URL on its own, but a string
      // of them never resolving is what burned the agent's resume loop
      // (ENG-10998) — count consecutive blips on the row itself (the
      // validation service stays stateless) and convert to a hold once the
      // threshold is hit, exactly like a genuine 'failed' verdict.
      const { cvValidationTransientCount } = await this.model.update({
        where: { id: existing.id },
        data: { cvValidationTransientCount: { increment: 1 } },
      })
      if (cvValidationTransientCount < CV_VALIDATION_TRANSIENT_HOLD_THRESHOLD) {
        throw new BadGatewayException(
          'CV pre-submission validation is temporarily unavailable; retry shortly',
        )
      }
      const reasons = [
        'Filing page could not be fetched after ' +
          `${CV_VALIDATION_TRANSIENT_HOLD_THRESHOLD} attempts; staff review ` +
          'needed',
      ]
      await this.recordCvValidationFailure(existing, user, campaign, reasons)
      throw new CvPreSubmissionValidationException(reasons)
    }

    // A genuine verdict supersedes past blips — reset so a later transient
    // run starts counting from zero rather than compounding toward the hold.
    if (existing.cvValidationTransientCount > 0) {
      await this.model.update({
        where: { id: existing.id },
        data: { cvValidationTransientCount: 0 },
      })
    }

    if (result.outcome === 'failed') {
      await this.recordCvValidationFailure(
        existing,
        user,
        campaign,
        result.reasons,
      )
      throw new CvPreSubmissionValidationException(result.reasons)
    }
  }

  // Once-only claim on cvValidationFailedAt before posting the internal Slack
  // alert — mirrors the cvInReviewEscalatedAt / pinSentDetectedAt claim
  // pattern. A failed post rolls the claim back (scoped to the exact
  // timestamp written) so the next attempt retries the alert.
  //
  // The claim is also scoped to peerlyIdentityId: null and to the
  // pre-Peerly submission claim being unclaimed-or-stale — the exact
  // condition submitToPeerlyForAgent's own claim uses to decide it may
  // (re)claim peerlySubmissionStartedAt. submitToPeerlyForAgent supports
  // concurrent callers and this gate runs before that claim, so a slower
  // caller can reach a failed verdict while a faster one is either (a)
  // already submitted (peerlyIdentityId set) or (b) actively mid-flight to
  // Peerly (peerlySubmissionStartedAt fresh) — in both cases this claim must
  // not land, or the row would carry cvValidationFailedAt and an eventual
  // peerlyIdentityId together, permanently. A *stale* (crashed, past-TTL)
  // submission claim must NOT block a real hold forever, so it uses the same
  // staleBefore threshold as the submission claim's own re-claim check.
  private async recordCvValidationFailure(
    existing: TcrCompliance,
    user: User,
    campaign: Campaign,
    reasons: string[],
  ): Promise<void> {
    const staleBefore = subMinutes(
      new Date(),
      PEERLY_SUBMISSION_CLAIM_TTL_MINUTES,
    )
    const claimedAt = new Date()
    const claim = await this.model.updateMany({
      where: {
        id: existing.id,
        cvValidationFailedAt: null,
        peerlyIdentityId: null,
        OR: [
          { peerlySubmissionStartedAt: null },
          { peerlySubmissionStartedAt: { lt: staleBefore } },
        ],
      },
      data: {
        cvValidationFailedAt: claimedAt,
        cvValidationFailureReasons: reasons,
      },
    })
    if (claim.count === 0) {
      return
    }

    const posted = await this.slack.message(
      {
        blocks: [
          {
            type: SlackMessageType.HEADER,
            text: {
              type: SlackMessageType.PLAIN_TEXT,
              text:
                '⛔ CV pre-submission validation failed — 10DLC ' +
                'registration held',
              emoji: true,
            },
          },
          {
            type: SlackMessageType.SECTION,
            text: {
              type: SlackMessageType.MRKDWN,
              text:
                `*Candidate:* ${getUserFullName(user)} (${user.email})\n` +
                `*Campaign:* campaignId=${campaign.id}\n` +
                `*Filing URL:* ${existing.filingUrl}\n` +
                '*Failed checks:*\n' +
                reasons.map((reason) => `• ${reason}`).join('\n'),
            },
          },
        ],
      },
      SlackChannel.bot10DlcCompliance,
    )
    if (posted !== undefined) {
      return
    }

    // If this rollback itself fails, the claim stays set forever with no
    // post ever sent — log loudly so it's visible rather than silently
    // stranding the record outside every future retry's claim attempt.
    try {
      await this.model.updateMany({
        where: { id: existing.id, cvValidationFailedAt: claimedAt },
        data: { cvValidationFailedAt: null, cvValidationFailureReasons: [] },
      })
      this.logger.error(
        { tcrComplianceId: existing.id },
        '[TCR Compliance] CV pre-submission validation alert failed to ' +
          'post; claim rolled back for retry',
      )
    } catch (err) {
      this.logger.error(
        { err, tcrComplianceId: existing.id },
        '[TCR Compliance] CV pre-submission validation alert failed and ' +
          'the claim rollback also failed; record is stuck unalerted until ' +
          'repaired',
      )
    }
  }

  async submitToPeerlyForAgent(
    user: User,
    campaign: Campaign,
  ): Promise<SubmitToPeerlyOutput> {
    const existing = await this.fetchByCampaignId(campaign.id)
    if (!existing) {
      throw new NotFoundException(
        `TcrCompliance record not found for campaignId=${campaign.id}; ` +
          `the agentic compliance flow must be initialized first`,
      )
    }

    if (existing.peerlyIdentityId) {
      return this.buildSubmitToPeerlyResponse(existing)
    }

    if (existing.internalTestingAt) {
      throw new ConflictException(
        'P2P submission is not available for test organizations',
      )
    }

    if (
      await this.isPastSmsCutoff({
        userId: user.id,
        campaign,
        tcrCompliance: existing,
        path: 'submit_to_peerly',
      })
    ) {
      throw smsComplianceCutoffException()
    }

    // Billing-outage hold: a prior submission hit Peerly's unrecoverable
    // "No payment method available" billing error. Retrying re-fails and spams
    // Peerly, so an agent resume / kickoff re-dispatch that lands here during
    // the cooldown is refused before touching Peerly — this is what breaks the
    // retry storm. The cooldown lets it probe again automatically once billing
    // clears.
    if (
      existing.peerlyBillingBlockedAt &&
      isAfter(
        existing.peerlyBillingBlockedAt,
        subMinutes(new Date(), PEERLY_BILLING_BLOCK_COOLDOWN_MINUTES),
      )
    ) {
      throw new ServiceUnavailableException(
        'Peerly Campaign Verify submission is on hold: Peerly reported a ' +
          `billing/account issue ("${PEERLY_NO_PAYMENT_METHOD_MESSAGE}"). ` +
          'Retrying is paused until the billing issue clears.',
      )
    }

    // Stage gate: only proceed when the candidate's website is live + the
    // domain is registered. Reject all earlier stages so an agent can't kick a
    // Peerly brand submission for an unverified/unregistered domain.
    //
    // The identity early-return above means this point is only ever reached
    // with peerlyIdentityId null, so the site-live stage here is
    // `ready_to_submit`, never `awaiting_pin` (which now requires an identity).
    // `filing_review_hold` is accepted deliberately: it carries the same
    // site-live precondition, and letting it through keeps the CV
    // pre-submission gate below as the single owner of the hold's error, so
    // the caller still gets the stored failure reasons instead of a generic
    // stage rejection.
    const stageBeforeSubmit =
      await this.complianceStateService.getStageForCampaign(campaign.id)
    if (
      stageBeforeSubmit !== ComplianceStage.ready_to_submit &&
      stageBeforeSubmit !== ComplianceStage.filing_review_hold
    ) {
      throw new UnprocessableEntityException(
        `Cannot submit TCR registration to Peerly until the candidate's ` +
          `website is published and live. Current compliance stage: ` +
          `${stageBeforeSubmit}. Wait for stage = ready_to_submit.`,
      )
    }

    // Content gate: never submit templated / too-short content to Peerly — it
    // is rejected as "not genuine". Read the persisted website (source of
    // truth), not the request input, so a retry can't smuggle content past it.
    const content = await this.websitesService.getContentForCampaign(
      campaign.id,
    )
    if (isGenericComplianceContent(content)) {
      throw new IncompleteComplianceProfileException(
        'Website content is not genuine enough to submit for 10DLC ' +
          'compliance: the candidate must add a real bio (>= ' +
          `${MIN_BIO_LENGTH} characters) and at least one real issue before ` +
          'submission.',
      )
    }

    // Source the website host from the campaign's registered domain (the apex
    // name, matching the legacy create() path), not from the agent request.
    // The awaiting_pin stage gate above guarantees the domain is registered
    // and the site is live, so a domain always exists here.
    const { domain } = await this.websitesService.findFirstOrThrow({
      where: { campaignId: campaign.id },
      include: { domain: true },
    })
    if (!domain) {
      throw new BadRequestException(
        'Campaign must have a domain to submit TCR compliance',
      )
    }
    const hostname = domain.name.replace(/^www\./, '')

    // Every Peerly field is sourced from the persisted TcrCompliance record —
    // the agent request is not trusted (the compliance_setup instruction
    // already promises gp-api reads the candidate's saved details itself).
    // Re-apply PR #643's filing-URL guards to the persisted value: a record
    // saved before that guard shipped can still carry a goodparty.org page,
    // the candidate's own campaign site, or (non-federal) an FEC filing URL,
    // all of which CampaignVerify deterministically rejects.
    const filingCheck = submitToPeerlyFilingSchema.safeParse({
      filingUrl: existing.filingUrl,
      officeLevel: existing.officeLevel,
      websiteHost: hostname,
    })
    if (!filingCheck.success) {
      throw new BadRequestException(
        filingCheck.error.issues.map((issue) => issue.message).join('; '),
      )
    }

    // The agent resolves the FEC committee id by scraping FEC public records,
    // which is unreliable — so it may be absent. The federal requirement is
    // enforced here against the value persisted on the TcrCompliance row (e.g.
    // backfilled by staff), re-checking presence + format so a federal brand
    // never reaches Peerly without a valid committee id.
    const fecCommitteeId = existing.fecCommitteeId ?? undefined
    if (existing.officeLevel === OfficeLevel.federal) {
      if (!fecCommitteeId) {
        throw new BadRequestException(
          'FEC Committee ID is required for federal office level',
        )
      }
      if (!FEC_COMMITTEE_ID_PATTERN.test(fecCommitteeId)) {
        throw new BadRequestException(
          'FEC Committee ID must be "C" followed by 8 digits (e.g., C00123456)',
        )
      }
    }

    // Pre-submission validation gate (ENG-10965): catches a junk filing URL,
    // a candidate name CampaignVerify can't find on the filing page, or a
    // filing that hasn't commenced, before any Peerly call. Runs before the
    // claim below so a held/transient outcome never claims the record.
    await this.assertCvPreSubmissionValid(existing, user, campaign)

    // Pre-Peerly claim: only one concurrent caller may proceed past this
    // point. The TTL allows re-claim if a prior caller crashed mid-flight
    // without clearing its claim.
    //
    // Also scoped to cvValidationFailedAt: null — the mirror image of the
    // race the failure claim above guards against. This gate runs before
    // this claim and re-reads nothing from the DB in between, so a
    // concurrent caller's 'passed' verdict (read before a slower caller's
    // 'failed' verdict won the failure claim) must not be allowed to win
    // this claim and submit to Peerly on a now-held record. Whichever claim
    // lands first — this one or the failure claim above — blocks the other.
    const staleBefore = subMinutes(
      new Date(),
      PEERLY_SUBMISSION_CLAIM_TTL_MINUTES,
    )
    const claimTimestamp = new Date()
    const claim = await this.model.updateMany({
      where: {
        id: existing.id,
        peerlyIdentityId: null,
        cvValidationFailedAt: null,
        OR: [
          { peerlySubmissionStartedAt: null },
          { peerlySubmissionStartedAt: { lt: staleBefore } },
        ],
      },
      data: { peerlySubmissionStartedAt: claimTimestamp },
    })

    if (claim.count === 0) {
      const current = await this.fetchByCampaignId(campaign.id)
      if (current?.peerlyIdentityId) {
        return this.buildSubmitToPeerlyResponse(current)
      }
      if (current?.cvValidationFailedAt) {
        throw new CvPreSubmissionValidationException(
          current.cvValidationFailureReasons,
        )
      }
      throw new ComplianceSubmissionInProgressException(
        `A Peerly submission is already in progress for ` +
          `campaignId=${campaign.id}; retry in a few seconds.`,
      )
    }

    const helperPayload: CreateTcrCompliancePayload = {
      ein: existing.ein,
      committeeName: existing.committeeName,
      filingUrl: existing.filingUrl,
      email: existing.email,
      phone: existing.phone,
      officeLevel: existing.officeLevel,
      fecCommitteeId,
      committeeType: existing.committeeType,
      candidateName: existing.candidateName,
      websiteDomain: hostname,
      // A record created from a manual address entry carries its structured
      // components; passing them through makes the Peerly submits read them
      // instead of resolving campaign.placeId.
      manualAddress:
        existing.filingAddressLine1 &&
        existing.filingCity &&
        existing.filingState &&
        existing.filingZip
          ? {
              addressLine1: existing.filingAddressLine1,
              addressLine2: existing.filingAddressLine2 ?? undefined,
              city: existing.filingCity,
              state: existing.filingState,
              zip: existing.filingZip,
            }
          : undefined,
    }

    let peerlyResult: PeerlySubmissionResult
    try {
      peerlyResult = await this.submitToPeerly(
        user,
        campaign,
        helperPayload,
        hostname,
      )
    } catch (error) {
      // Roll back this caller's claim and, on a billing outage, stamp the hold
      // in ONE transaction. If these were separate writes, a crash between them
      // could release the claim while leaving peerlyBillingBlockedAt unset — the
      // next resume would then find no cooldown, bypass the guard, and re-storm
      // Peerly, which is exactly what the hold prevents.
      let rejectedStamped = false
      try {
        let ownedClaim = false
        await this.client.$transaction(async (tx) => {
          // Roll back only this caller's claim by matching the exact timestamp
          // we wrote. A TTL re-claimant (caller B, after our call exceeded TTL)
          // will have a different timestamp, so its in-flight claim isn't
          // disturbed.
          const released = await tx.tcrCompliance.updateMany({
            where: {
              id: existing.id,
              peerlyIdentityId: null,
              peerlySubmissionStartedAt: claimTimestamp,
            },
            data: { peerlySubmissionStartedAt: null },
          })
          // released.count === 0 means a TTL re-claimant owns the record now;
          // only the claim owner may stamp rejected (and fire the event),
          // otherwise both callers would emit for the same rejection.
          ownedClaim = released.count > 0
          if (error instanceof PeerlyBillingException) {
            await tx.tcrCompliance.update({
              where: { id: existing.id },
              data: { peerlyBillingBlockedAt: new Date() },
            })
          }
          if (error instanceof PeerlyCvRejectionException && ownedClaim) {
            // A CV data rejection re-fails deterministically until the
            // candidate corrects their filing details, and createAgentic
            // treats `rejected` as retryable (delete + recreate), so this is
            // the designed lifecycle state — not a dead end.
            await tx.tcrCompliance.update({
              where: { id: existing.id },
              data: { status: TcrComplianceStatus.rejected },
            })
          }
        })
        rejectedStamped = ownedClaim
      } catch (rollbackErr) {
        // If the rollback/stamp transaction itself fails, the claim TTL will
        // release the held claim later. Log and fall through so the original
        // error (e.g. PeerlyBillingException) is always the one rethrown.
        this.logger.error(
          { rollbackErr, campaignId: campaign.id },
          '[TCR Compliance] Failed to roll back Peerly submission claim; ' +
            'TTL will recover',
        )
      }
      // Only fire once the rejected stamp actually committed: if the rollback
      // transaction failed, the record stays non-rejected and the
      // deterministic retry would fire this event a second time.
      if (error instanceof PeerlyCvRejectionException && rejectedStamped) {
        void this.analytics
          .track(user.id, EVENTS.Outreach.ComplianceRejected, {
            rejection_source: 'cv_submit',
            rejection_reason: error.message,
            ...(campaign.data.hubspotId
              ? { company_hubspot_id: campaign.data.hubspotId }
              : {}),
          })
          .catch(() => undefined)
      }
      throw error
    }

    const updated = await this.model.update({
      where: { id: existing.id },
      data: {
        // Every Peerly field was already sourced from this record; only the
        // canonical website host, postal address, and the Peerly result need
        // persisting back. A manual-address record keeps its composed postal
        // address — campaign.formattedAddress may hold an unrelated address
        // from another flow.
        websiteDomain: hostname,
        postalAddress: existing.filingAddressLine1
          ? existing.postalAddress
          : (campaign.formattedAddress ?? existing.postalAddress),
        peerlyIdentityId: peerlyResult.peerlyIdentityId,
        peerlyIdentityProfileLink: peerlyResult.peerlyIdentityProfileLink,
        peerly10DLCBrandSubmissionKey:
          peerlyResult.peerly10DLCBrandSubmissionKey,
        // Peerly's GET-CV-request response doesn't carry verification_id, so
        // when the helper skipped CV submission (existing CV found), it
        // returns null. Fall back to the persisted value so a real ID isn't
        // overwritten on retry.
        peerlyCvVerificationId:
          peerlyResult.cvVerificationId ?? existing.peerlyCvVerificationId,
        // Submission succeeded — clear any prior billing hold.
        peerlyBillingBlockedAt: null,
      },
    })

    this.logger.info(
      `[TCR Compliance] submitToPeerlyForAgent complete for ` +
        `campaignId=${campaign.id}, tcrComplianceId=${updated.id}, ` +
        `peerlyIdentityId=${updated.peerlyIdentityId}`,
    )

    return this.buildSubmitToPeerlyResponse(updated)
  }

  private async buildSubmitToPeerlyResponse(
    record: TcrCompliance,
  ): Promise<SubmitToPeerlyOutput> {
    // Stage-only lookup: findStateForCampaign now fires a Peerly retrieve_cv
    // call at awaiting_pin, which must not sit on this write-completion path.
    const stage = await this.complianceStateService.getStageForCampaign(
      record.campaignId,
    )
    if (!record.peerlyIdentityId) {
      throw new BadGatewayException(
        `Cannot build submit-to-peerly response for tcrComplianceId=` +
          `${record.id}: peerlyIdentityId is unexpectedly null`,
      )
    }
    return {
      tcrComplianceId: record.id,
      peerlyIdentityId: record.peerlyIdentityId,
      peerlyIdentityProfileLink: record.peerlyIdentityProfileLink,
      peerly10DLCBrandSubmissionKey: record.peerly10DLCBrandSubmissionKey,
      peerlyVerificationId: record.peerlyCvVerificationId,
      stage,
      pinDeliveryChannels: { email: record.email, phone: record.phone },
    }
  }

  async createAgentic(
    user: User,
    campaign: Campaign,
    payload: CreateAgenticTcrCompliancePayload,
  ) {
    if (!user.clerkId) {
      throw new BadRequestException(
        'User must have a Clerk ID to start the agentic compliance flow',
      )
    }

    const existing = await this.fetchByCampaignId(campaign.id)
    const isRetryableFailure =
      existing?.status === TcrComplianceStatus.error ||
      existing?.status === TcrComplianceStatus.rejected

    if (existing && !isRetryableFailure) {
      // Recovery path for a held pre-submission validation failure or an
      // admin override (ENG-10965): no Peerly identity exists yet on such a
      // record (the gate runs before any Peerly call), so updating the
      // corrected filing data in place is safe. Clear both the hold and the
      // override so the next submission attempt re-validates instead of
      // reusing a stale verdict or a stale bypass — an override is scoped to
      // the data it was granted for; new data must be checked fresh.
      if (
        (existing.cvValidationFailedAt || existing.cvValidationOverriddenAt) &&
        !existing.peerlyIdentityId &&
        (payload.filingUrl !== existing.filingUrl ||
          payload.candidateName !== existing.candidateName)
      ) {
        const updated = await this.model.update({
          where: { id: existing.id },
          data: {
            filingUrl: payload.filingUrl,
            candidateName: payload.candidateName,
            cvValidationFailedAt: null,
            cvValidationFailureReasons: [],
            cvValidationOverriddenAt: null,
            cvValidationTransientCount: 0,
          },
        })
        return { record: updated, created: false }
      }
      return { record: existing, created: false }
    }

    const {
      ein,
      committeeName,
      websiteDomain,
      placeId,
      formattedAddress,
      manualAddress,
      ...rest
    } = payload

    let record: TcrCompliance
    try {
      record = await this.client.$transaction(
        async (tx) => {
          // Manual entry leaves campaign.placeId/formattedAddress untouched:
          // they may carry an address from another flow (e.g. onboarding)
          // that other features read, and the compliance address lives on
          // the TcrCompliance columns in that case.
          const updatedCampaign = await this.campaignsService.updateJsonFields(
            campaign.id,
            {
              details: {
                einNumber: ein,
                campaignCommittee: committeeName,
              },
              placeId,
              formattedAddress,
            },
            false,
            undefined,
            tx,
          )

          if (!updatedCampaign) {
            throw new NotFoundException(
              `Campaign ${campaign.id} not found while updating compliance details`,
            )
          }

          if (existing) {
            await tx.tcrCompliance.deleteMany({ where: { id: existing.id } })
          }

          return tx.tcrCompliance.create({
            data: {
              ...rest,
              ein,
              committeeName,
              websiteDomain: websiteDomain ?? '',
              postalAddress: manualAddress
                ? formatManualFilingAddress(manualAddress)
                : (updatedCampaign.formattedAddress ?? ''),
              ...manualFilingAddressColumns(manualAddress),
              campaignId: campaign.id,
            },
          })
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      )
    } catch (err) {
      if (isPrismaError(err, 'P2002')) {
        const raced = await this.fetchByCampaignId(campaign.id)
        if (raced) {
          this.logger.info(
            `[TCR Compliance] Agentic kickoff lost race for campaignId=${campaign.id}; returning record created by parallel request`,
          )
          return { record: raced, created: false }
        }
        this.logger.error(
          { err, campaignId: campaign.id, target: err.meta?.target },
          '[TCR Compliance] P2002 on create with no racing record found — likely a unique constraint other than campaignId',
        )
        throw new BadGatewayException(
          'Failed to create TCR compliance record due to a constraint violation',
        )
      }
      throw err
    }

    // Pre-payment submissions defer dispatch to the payment
    // webhook so the agent never provisions a domain/site for an unpaid
    // candidate. Already-Pro submissions (post-payment
    // resubmission) enqueue immediately, as before. Test-org rows skip
    // dispatch entirely — internalTestingAt marks them synthetic.
    if (
      campaign.isPro &&
      !record.internalTestingAt &&
      !(await this.isPastSmsCutoff({
        userId: user.id,
        campaign,
        tcrCompliance: record,
        path: 'agentic',
      }))
    ) {
      try {
        await this.claimAndEnqueueKickoff(record, user.clerkId)
      } catch (err) {
        try {
          await this.model.update({
            where: { id: record.id },
            data: { status: TcrComplianceStatus.error },
          })
        } catch (updateErr) {
          this.logger.error(
            { updateErr, tcrComplianceId: record.id },
            '[TCR Compliance] Failed to mark record as error after kickoff send failure; sweep will recover',
          )
        }
        throw err
      }
    }

    try {
      await this.crmCampaignsService.trackCampaign(campaign.id)
    } catch (err) {
      this.logger.error(
        { err, campaignId: campaign.id },
        '[TCR Compliance] CRM tracking failed after agentic kickoff enqueued; agent run will continue',
      )
    }

    this.logger.info(
      `[TCR Compliance] Agentic flow kicked off for campaignId=${campaign.id}, tcrComplianceId=${record.id}`,
    )

    return { record, created: true }
  }

  // Webhook entry point: enqueue the compliance_setup kickoff for a campaign
  // that has already submitted its TCR record but deferred dispatch until
  // payment. No-ops when no record exists yet (candidate paid before filing)
  // — the eventual createAgentic submit will enqueue because the campaign is
  // now Pro.
  async enqueueAgenticKickoffIfNeeded(campaignId: number) {
    const record = await this.fetchByCampaignId(campaignId)
    if (!record || record.internalTestingAt) {
      return
    }

    const campaign = await this.campaignsService.findUnique({
      where: { id: campaignId },
      include: { user: true },
    })
    if (!campaign || complianceDispatchRefusal(campaign, record)) return
    const clerkUserId = campaign.user?.clerkId
    if (!clerkUserId) {
      this.logger.error(
        { campaignId, tcrComplianceId: record.id },
        '[TCR Compliance] Cannot enqueue agentic kickoff: ' +
          'campaign has no Clerk user',
      )
      return
    }

    if (
      await this.isPastSmsCutoff({
        userId: campaign.userId,
        campaign,
        tcrCompliance: record,
        path: 'kickoff',
      })
    ) {
      return
    }

    await this.claimAndEnqueueKickoff(record, clerkUserId)
  }

  // Verification takes about two weeks, so a candidate who has not filed and
  // paid (kickoffSentAt) by the cutoff could not text before election day.
  // Logs and fires the blocked event when the window is closed.
  async isPastSmsCutoff({
    userId,
    campaign,
    tcrCompliance,
    path,
  }: {
    userId: number
    campaign: Campaign
    tcrCompliance: Pick<
      TcrCompliance,
      'kickoffSentAt' | 'internalTestingAt' | 'peerlyIdentityId'
    > | null
    path: 'agentic' | 'legacy' | 'kickoff' | 'submit_to_peerly'
  }): Promise<boolean> {
    const now = new Date()
    const { smsCompliance, generalElectionDate } = smsComplianceWindow({
      electionDate: campaign.details?.electionDate,
      tcrCompliance,
      now,
    })
    if (smsCompliance !== SmsComplianceWindow.closed || !generalElectionDate) {
      return false
    }

    const daysToElection = Math.round(
      differenceInHours(
        parseIsoDateAsUTC(generalElectionDate),
        getMidnightForDate(now),
      ) / 24,
    )
    this.logger.info(
      { campaignId: campaign.id, path, daysToElection },
      '[TCR Compliance] Past the SMS compliance cutoff; not starting ' +
        'compliance',
    )
    try {
      await this.analytics.track(
        userId,
        EVENTS.Outreach.ComplianceSubmissionBlocked,
        { path, days_to_election: daysToElection, campaignId: campaign.id },
      )
    } catch (err) {
      this.logger.error(
        { err, campaignId: campaign.id },
        '[TCR Compliance] Failed to track compliance submission blocked',
      )
    }
    return true
  }

  // Single source of the kickoff job's payload, shared by createAgentic
  // (already-Pro submit) and the payment webhook. The atomic claim on
  // kickoffSentAt is the idempotency guard: a webhook replay or a
  // submit->pay->submit race finds it already set and short-circuits, so the
  // agent is dispatched exactly once.
  private async claimAndEnqueueKickoff(
    record: TcrCompliance,
    clerkUserId: string,
  ) {
    // Dispatch gate: a run kicked off for a profile that can't pass the
    // publish gate fails terminally at publish_website (profile_incomplete),
    // burning a paid run and stranding the record (nothing retries once
    // kickoffSentAt is stamped). Returning here without claiming leaves
    // kickoffSentAt null — the deferral mechanism: the record stays in the
    // stranded-kickoff sweep's candidate set and dispatches automatically
    // once the candidate authors a genuine bio + policy issue.
    let publishable: boolean
    try {
      const campaign = await this.campaignsService.findUnique({
        where: { id: record.campaignId },
        include: {
          user: true,
          campaignPositions: { include: { topIssue: true } },
        },
      })
      if (!campaign?.user) {
        this.logger.error(
          { campaignId: record.campaignId, tcrComplianceId: record.id },
          '[TCR Compliance] Cannot enqueue agentic kickoff: campaign or ' +
            'its user is missing',
        )
        return
      }
      if (complianceDispatchRefusal(campaign, record)) return
      const content = await this.websitesService.getContentForCampaign(
        record.campaignId,
      )
      publishable = wouldBePublishableAfterFallbacks(
        content,
        campaign.user,
        campaign,
      )
    } catch (err) {
      // A transient fetch failure must not propagate: createAgentic's catch
      // would mark the record `error`, which removes it from the sweep's
      // `submitted` candidate set — stranding it with kickoffSentAt null.
      // Returning without claiming leaves it deferred; the sweep re-evaluates
      // the gate next cycle.
      this.logger.error(
        { err, campaignId: record.campaignId, tcrComplianceId: record.id },
        '[TCR Compliance] Failed to evaluate the kickoff dispatch gate; ' +
          'leaving kickoffSentAt null so the stranded-kickoff sweep retries',
      )
      return
    }
    if (!publishable) {
      this.logger.info(
        { campaignId: record.campaignId, tcrComplianceId: record.id },
        '[TCR Compliance] Deferring agentic kickoff: candidate profile ' +
          'incomplete (no genuine bio/policy issue); the stranded-kickoff ' +
          'sweep dispatches once the profile is completed',
      )
      return
    }

    // Claim and send in one transaction so concurrent callers can't both
    // enqueue: only the caller that flips kickoffSentAt from null wins, and a
    // failed send leaves it null for the stranded-kickoff sweep.
    await this.client.$transaction(async (tx) => {
      const claim = await tx.tcrCompliance.updateMany({
        where: { ...kickoffQueueEligibility(), id: record.id },
        data: { kickoffSentAt: new Date() },
      })
      if (claim.count === 0) {
        return
      }
      await this.jobs.send(
        'agenticComplianceKickoff',
        {
          campaignId: record.campaignId,
          tcrComplianceId: record.id,
          clerkUserId,
        },
        { group: String(record.campaignId), tx },
      )
    })
  }

  // The agenticComplianceKickoff job's worker. Every refusal below completes
  // the job with a log line; a throw retries it.
  async handleAgenticKickoff(payload: {
    campaignId: number
    tcrComplianceId: string
    clerkUserId: string
  }): Promise<void> {
    await this.kickoffComplianceSetup(payload)
  }

  private async kickoffComplianceSetup(
    {
      campaignId,
      tcrComplianceId,
      clerkUserId,
    }: {
      campaignId: number
      tcrComplianceId: string
      clerkUserId?: string
    },
    staff?: { retry?: StaffComplianceRetry },
  ): Promise<{ runId: string } | null> {
    const record = await this.model.findUnique({
      where: { id: tcrComplianceId },
    })
    if (!record || record.campaignId !== campaignId) {
      this.logger.warn(
        { campaignId, tcrComplianceId },
        '[TCR Compliance] Kickoff for unknown or mismatched record; dropping',
      )
      return null
    }

    const campaign = await this.campaignsService.findUnique({
      where: { id: campaignId },
      include: {
        user: true,
        campaignPositions: { include: { topIssue: true } },
      },
    })
    if (!campaign?.user) {
      this.logger.warn(
        { campaignId, tcrComplianceId },
        '[TCR Compliance] Kickoff for unknown campaign or user; dropping',
      )
      return null
    }

    const refusal = complianceDispatchRefusal(campaign, record)
    if (refusal) {
      if (staff) throw new ConflictException(refusal)
      if (!campaign.isPro && record.kickoffSentAt && !record.agenticRunId) {
        await this.clearUnpaidKickoff({
          id: record.id,
          kickoffSentAt: record.kickoffSentAt,
          agenticRunId: null,
          agenticDispatchAttemptedAt: record.agenticDispatchAttemptedAt,
        })
      }
      this.logger.info({ campaignId, tcrComplianceId }, refusal)
      return null
    }
    if (
      record.status !== TcrComplianceStatus.submitted ||
      record.peerlyIdentityId
    ) {
      if (staff) {
        throw new ConflictException(
          'This filing is no longer awaiting submission.',
        )
      }
      return null
    }

    if (
      staff &&
      record.peerlySubmissionStartedAt &&
      !isAfter(
        subMinutes(new Date(), PEERLY_SUBMISSION_CLAIM_TTL_MINUTES),
        record.peerlySubmissionStartedAt,
      )
    ) {
      throw new ConflictException(PEERLY_SUBMISSION_IN_PROGRESS)
    }

    // campaign.details is a freeform JSON column; electionDate is typed as
    // `string?` in the shadow types but the Zod input schema doesn't enforce
    // YYYY-MM-DD. The agent uses this for {mm}/{month_abbreviation}/{yyyy}
    // placeholder expansion, so a wrong-format value (e.g. "11/02/2027" or
    // "November 2027") would feed malformed substrings into domain generation.
    // Reject at the boundary instead of letting it propagate.
    const electionDate = campaign.details.electionDate
    if (
      !electionDate ||
      !YYYY_MM_DD.test(electionDate) ||
      !isValid(parseISO(electionDate))
    ) {
      this.logger.error(
        { campaignId, tcrComplianceId, electionDate },
        '[TCR Compliance] Cannot dispatch compliance_setup: ' +
          'campaign.details.electionDate is missing or not a valid ' +
          'YYYY-MM-DD date',
      )
      if (staff) {
        throw new BadRequestException(
          'Set a valid election date before retrying.',
        )
      }
      // Guard on agenticRunId IS NULL: a retried job arriving after a
      // successful dispatch (e.g., user edited the campaign and broke
      // electionDate in between) must not overwrite status on a live record.
      await this.model.updateMany({
        where: { id: tcrComplianceId, agenticRunId: null },
        data: { status: TcrComplianceStatus.error },
      })
      return null
    }

    const candidateLastName = campaign.user.lastName?.trim()
    if (!candidateLastName) {
      this.logger.error(
        { campaignId, tcrComplianceId },
        '[TCR Compliance] Cannot dispatch compliance_setup: ' +
          'the campaign owner has no last name',
      )
      if (staff) {
        throw new BadRequestException(
          'Set the candidate last name before retrying.',
        )
      }
      await this.model.updateMany({
        where: { id: tcrComplianceId, agenticRunId: null },
        data: { status: TcrComplianceStatus.error },
      })
      return null
    }

    // Peerly TCR submission resolves the postal address from the record's
    // manual filing-address columns or from campaign.placeId
    // (peerlyIdentity.service resolveFilingAddress). With neither, the run
    // publishes a site, reaches website_verified_live, then can't submit —
    // and the agent reports `partial`, so the resume sweep re-dispatches a
    // full paid run every few minutes until it gives up (~$10 burned per
    // stuck candidate). Reject at kickoff so the candidate is told to add
    // their address instead of looping.
    if (!campaign.placeId?.trim() && !record.filingAddressLine1) {
      this.logger.error(
        { campaignId, tcrComplianceId },
        '[TCR Compliance] Cannot dispatch compliance_setup: ' +
          'campaign.placeId is missing and the record has no manual ' +
          'filing address; Peerly requires a postal address',
      )
      if (staff)
        throw new BadRequestException('Add a filing address before retrying.')
      await this.model.updateMany({
        where: { id: tcrComplianceId, agenticRunId: null },
        data: { status: TcrComplianceStatus.error },
      })
      return null
    }

    if (staff) {
      return this.dispatchStaffComplianceSetup({
        campaign,
        user: campaign.user,
        record,
        candidateLastName,
        electionDate,
        retry: staff.retry,
      })
    }
    if (!clerkUserId) return null

    // The agent buys a domain and publishes this campaign's website but can't
    // create one or author missing copy. Legacy-Pro candidates reach this flow
    // without the pre-payment candidate-profile step that builds the site, so
    // guarantee a publishable site before dispatch. Runs before the claim:
    // same-campaign kickoffs are serialized by the job's campaign group, and
    // a failure here retries cleanly with no claim to roll back.
    await this.websitesService.ensureCompliancePublishableWebsite(
      campaign.user,
      campaign,
    )

    // Defense-in-depth behind the producer-side gate in
    // claimAndEnqueueKickoff: kickoffs enqueued before that gate shipped (or
    // by a path that skips it) can still arrive for a profile the fallbacks
    // above couldn't complete — they never invent a bio or an issue. Without
    // this re-check the run dispatches and fails terminally at
    // publish_website (profile_incomplete). Roll the kickoff claim back to
    // null instead so the record re-enters the deferral loop and the
    // stranded-kickoff sweep dispatches once the profile is completed. The
    // rollback is scoped to the claim timestamp this kickoff was enqueued
    // under (and to no run having been dispatched) so a newer claim isn't
    // cleared. First-pass records only (`agenticRunId` null): a record with
    // a prior run must fall through to the FAILED/SUPERSEDED retake logic
    // below — deferring it here would no-op the rollback (its agenticRunId
    // is set) and strand it with kickoffSentAt stamped, invisible to the
    // sweep.
    if (!record.agenticRunId) {
      const persistedContent =
        await this.websitesService.getContentForCampaign(campaignId)
      if (isGenericComplianceContent(persistedContent)) {
        this.logger.info(
          { campaignId, tcrComplianceId },
          '[TCR Compliance] Deferring dispatch at kickoff: candidate ' +
            'profile incomplete after publish fallbacks; kickoff claim ' +
            'rolled back',
        )
        await this.model.updateMany({
          where: {
            id: tcrComplianceId,
            agenticRunId: null,
            kickoffSentAt: record.kickoffSentAt,
          },
          data: { kickoffSentAt: null },
        })
        return null
      }
    }

    // Atomic claim before dispatchRun to prevent duplicate dispatches under
    // at-least-once job delivery (worker crashes, retries, concurrent
    // workers). Pattern mirrors the Peerly submission claim above. The claim
    // is keyed by agenticRunId being null (no successful dispatch yet) and
    // either no in-flight claim or a stale one past TTL. Staff retries take
    // the same claim with `requireNoRun: false`.
    let isRecovery = false
    const { claimed, claimTimestamp } =
      await this.claimComplianceSetupDispatch(tcrComplianceId)
    const claimStaleBefore = subMinutes(
      claimTimestamp,
      AGENTIC_DISPATCH_CLAIM_TTL_MINUTES,
    )

    if (!claimed) {
      // Idempotency branches intentionally exclude FAILED from the skip path.
      // Per gp-api/CLAUDE.md "Idempotency check breadth", FAILED runs must
      // remain eligible for re-dispatch — dispatchRun writes RUNNING then
      // flips to FAILED on SQS-send failure, and a dead Fargate task is
      // reconciled to FAILED by the gp-ai ECS task-reaper; including
      // FAILED here would permanently strand both.
      const current = await this.model.findUnique({
        where: { id: tcrComplianceId },
      })
      if (!current) {
        return null
      }
      if (current.agenticRunId) {
        const existingRun = await this.findComplianceSetupRunById(
          current.agenticRunId,
        )
        // A live run — or, on the PMF Engine, one waiting to be resumed —
        // already owns this record, so skip. SUPERSEDED falls through to the
        // retake block below for legacy continuations that did not transfer
        // ownership to the successor.
        if (
          existingRun &&
          (existingRun.stage === 'live' || existingRun.stage === 'completed')
        ) {
          this.logger.info(
            {
              tcrComplianceId,
              existingRunId: existingRun.runId,
              engine: existingRun.engine,
              stage: existingRun.stage,
            },
            '[TCR Compliance] Agent run already dispatched for record; skipping',
          )
          return null
        }
        if (
          existingRun &&
          (existingRun.stage === 'failed' || existingRun.stage === 'superseded')
        ) {
          // A stale FAILED or SUPERSEDED pointer can name a predecessor whose
          // successor already finished the work. Re-dispatching over that
          // success would buy a second domain and submit the brand twice, so
          // ask the newest run of this campaign on either engine first.
          const latestRun = await this.findLatestComplianceSetupRun({
            organizationSlug: campaign.organizationSlug,
            campaignId,
          })
          if (
            latestRun?.stage === 'completed' &&
            latestRun.runId !== current.agenticRunId
          ) {
            this.logger.info(
              {
                tcrComplianceId,
                runId: latestRun.runId,
                engine: latestRun.engine,
              },
              '[TCR Compliance] A successor run already completed for this ' +
                'campaign; not re-dispatching the failed predecessor',
            )
            return null
          }
          // A delayed successor can own the work while the pointer still names
          // its predecessor. Preserve the pointer for reporting and recovery.
          const liveRunId = await this.findLiveComplianceSetupRun({
            organizationSlug: campaign.organizationSlug,
            campaignId,
          })
          if (liveRunId) {
            this.logger.info(
              {
                tcrComplianceId,
                liveRunId,
                existingRunId: current.agenticRunId,
              },
              '[TCR Compliance] A live successor run owns this campaign; ' +
                'not retaking the dead predecessor',
            )
            return null
          }
          const retake = await this.model.updateMany({
            where: {
              id: tcrComplianceId,
              agenticRunId: current.agenticRunId,
              // The retake IS this caller's claim, so it needs the same
              // staleness guard: a staff retry that just took the slot with
              // `requireNoRun: false` wrote a fresh timestamp, and clearing
              // it would let a second run start beside theirs.
              OR: [
                { agenticDispatchAttemptedAt: null },
                { agenticDispatchAttemptedAt: { lt: claimStaleBefore } },
              ],
            },
            data: {
              agenticRunId: null,
              agenticDispatchAttemptedAt: claimTimestamp,
            },
          })
          if (retake.count === 0) {
            this.logger.info(
              { tcrComplianceId },
              '[TCR Compliance] Lost race to re-dispatch prior run; skipping',
            )
            return null
          }
          // Signal to the agent that this is a re-dispatch over a prior failure;
          // it will consult durable compliance state and skip completed steps
          // instead of restarting from step 1 (re-buying domain, etc.).
          isRecovery = true
        } else {
          // The run row is missing — a concurrent caller is mid-dispatch
          // between its claim and the row it creates (the PMF Engine's
          // dispatchRun, or gp-api's transaction that writes AgentRun and the
          // pointer together). That caller's job retries if it crashes, and
          // the claim TTL clears the slot in <=5min.
          this.logger.info(
            { tcrComplianceId, existingRunId: current.agenticRunId },
            '[TCR Compliance] Concurrent dispatch in progress; skipping',
          )
          return null
        }
      } else {
        this.logger.info(
          { tcrComplianceId },
          '[TCR Compliance] Concurrent claim in progress; skipping',
        )
        return null
      }
    }

    // Cross-engine duplicate gate. The record's pointer can lag a run started
    // by a staff retry, and a revert of the deploy that flipped this agent's
    // engine leaves runs on the other table the pointer never named — so ask
    // both engines, by org and campaign, before spending a run. The pointer
    // is deliberately NOT repointed at a run this caller did not start.
    const liveRunId = await this.findLiveComplianceSetupRun({
      organizationSlug: campaign.organizationSlug,
      campaignId,
    })
    if (liveRunId) {
      // Only this caller's dispatch slot is released. The persisted
      // `kickoffSentAt` is left exactly as it was: clearing it here would race
      // the next producer into enqueueing another kickoff and could undo the
      // grandfathering the cutoff check already gave a record, while the live
      // run above is the thing that already owns this campaign's work.
      await this.releaseComplianceSetupDispatch(tcrComplianceId, claimTimestamp)
      this.logger.info(
        { campaignId, tcrComplianceId, liveRunId },
        '[TCR Compliance] A compliance_setup run is already live on an ' +
          'engine; skipping dispatch',
      )
      return null
    }

    const dispatch = await this.dispatchComplianceSetupRun({
      organizationSlug: campaign.organizationSlug,
      campaignId,
      tcrComplianceId,
      source: 'kickoff',
      kickoffSentAt: record.kickoffSentAt,
      clerkUserId,
      candidateFirstName: campaign.user.firstName ?? '',
      candidateLastName,
      electionDate,
      isRecovery,
      claimTimestamp,
    })

    if (!dispatch) {
      return null
    }

    this.logger.info(
      { campaignId, tcrComplianceId, runId: dispatch.runId },
      '[TCR Compliance] Dispatched compliance_setup agent run',
    )
    return dispatch
  }

  // The engine a new compliance_setup run goes to, read at call time the way
  // every migrated agent reads it: gp-api's own agent when AGENTS_ON_GP_API
  // names this experiment, the PMF Engine otherwise. Unset (local, and any env
  // that has not named it) keeps the PMF Engine, so the switch never moves on
  // its own.
  //
  // Resolved dynamically, not imported statically: the agents registry imports
  // this agent's tools, which reach back into this module, so a static import
  // closes a cycle and leaves one side undefined whichever file loaded first.
  private async complianceSetupRunsOnGpApi(): Promise<boolean> {
    const { runsOnGpApi } = await import('@/agents/agents.registry.js')
    return runsOnGpApi(COMPLIANCE_SETUP_EXPERIMENT_TYPE)
  }

  private async dispatchStaffComplianceSetup({
    campaign,
    user,
    record,
    candidateLastName,
    electionDate,
    retry,
  }: {
    campaign: CampaignWith<'campaignPositions'>
    user: User
    record: TcrCompliance
    candidateLastName: string
    electionDate: string
    retry?: StaffComplianceRetry
  }): Promise<{ runId: string } | null> {
    const { claimed, claimTimestamp } = await this.claimComplianceSetupDispatch(
      record.id,
      { requireNoRun: false },
    )
    if (!claimed) {
      throw new ConflictException(
        'No run was queued because this filing has a recent dispatch claim. ' +
          'Check for an active run. If none exists, retry after 5 minutes.',
      )
    }
    try {
      const scope = {
        organizationSlug: campaign.organizationSlug,
        campaignId: campaign.id,
      }
      const liveRunId = await this.findLiveComplianceSetupRun(scope)
      if (liveRunId) {
        throw new ConflictException(
          `Compliance run ${liveRunId} is active. Wait for it to finish.`,
        )
      }
      const latest = await this.client.agentRun.findFirst({
        where: {
          organizationSlug: scope.organizationSlug,
          agentName: COMPLIANCE_SETUP_EXPERIMENT_TYPE,
          AND: [
            { input: { path: ['campaignId'], equals: campaign.id } },
            { input: { path: ['tcrComplianceId'], equals: record.id } },
          ],
        },
        orderBy: [
          { createdAt: Prisma.SortOrder.desc },
          { id: Prisma.SortOrder.desc },
        ],
        select: { id: true, status: true },
      })
      if (retry && 'runId' in retry && latest?.id !== retry.runId) {
        throw new ConflictException(
          'Only the latest failed run for the current filing can be retried.',
        )
      }
      if (retry && 'historicalRun' in retry) {
        const laterFinished = await findLaterFinishedComplianceRun(
          this.client,
          scope.organizationSlug,
          campaign.id,
          retry.historicalRun.createdAt,
        )
        if (laterFinished) {
          throw new ConflictException(
            `A newer compliance run (${laterFinished}) already completed.`,
          )
        }
      }
      if (latest && latest.status !== AgentRunStatus.failed) {
        throw new ConflictException(
          `Compliance run ${latest.id} is ${latest.status}. ` +
            'Only failed runs can be retried.',
        )
      }
      const smsWindow = smsComplianceWindow({
        electionDate,
        tcrCompliance: record,
        now: new Date(),
      })
      if (smsWindow.smsCompliance === SmsComplianceWindow.closed) {
        throw smsComplianceCutoffException()
      }
      await this.websitesService.ensureCompliancePublishableWebsite(
        user,
        campaign,
      )
      const content = await this.websitesService.getContentForCampaign(
        campaign.id,
      )
      if (isGenericComplianceContent(content)) {
        throw new ConflictException(
          'Complete the campaign bio and add a policy issue before retrying.',
        )
      }
      return await this.dispatchComplianceSetupRun({
        ...scope,
        tcrComplianceId: record.id,
        candidateLastName,
        electionDate,
        claimTimestamp,
        source: 'staff',
      })
    } finally {
      await this.releaseComplianceSetupDispatch(record.id, claimTimestamp, {
        requireNoRun: false,
      })
    }
  }

  private async clearUnpaidKickoff(
    where: Prisma.TcrComplianceWhereInput,
    tx?: Prisma.TransactionClient,
  ) {
    await (tx?.tcrCompliance ?? this.model).updateMany({
      where: {
        ...where,
        status: TcrComplianceStatus.submitted,
        peerlyIdentityId: null,
        internalTestingAt: null,
        campaign: { isPro: false },
      },
      data: { kickoffSentAt: null },
    })
  }

  private async holdEligibleDispatch(
    target: ComplianceSetupDispatchTarget,
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const where = {
      id: target.tcrComplianceId,
      campaignId: target.campaignId,
      agenticDispatchAttemptedAt: target.claimTimestamp,
      ...(target.source === 'kickoff' && {
        kickoffSentAt: target.kickoffSentAt,
        agenticRunId: null,
      }),
    }
    const held = await (tx?.tcrCompliance ?? this.model).updateMany({
      where: {
        ...where,
        ...COMPLIANCE_DISPATCH_ELIGIBILITY,
        ...(target.source === 'staff' && {
          AND: {
            OR: [
              { peerlySubmissionStartedAt: null },
              {
                peerlySubmissionStartedAt: {
                  lt: subMinutes(
                    new Date(),
                    PEERLY_SUBMISSION_CLAIM_TTL_MINUTES,
                  ),
                },
              },
            ],
          },
        }),
      },
      data: { agenticDispatchAttemptedAt: target.claimTimestamp },
    })
    if (!held.count && target.source === 'kickoff' && target.kickoffSentAt) {
      await this.clearUnpaidKickoff(where, tx)
    }
    return held.count > 0
  }

  // Hands one dispatch to the chosen engine. Returns null when nothing was
  // dispatched and the caller should complete the job (no queue configured in
  // this env, or a synthetic org). A throw releases the claim and propagates,
  // so the job retries.
  private async dispatchComplianceSetupRun(
    target: ComplianceSetupDispatchTarget,
  ): Promise<{ runId: string } | null> {
    const { campaignId, tcrComplianceId, claimTimestamp } = target
    if (
      target.source === 'kickoff' &&
      !(await this.complianceSetupRunsOnGpApi())
    ) {
      return this.dispatchComplianceSetupToPmf(target)
    }

    // The PMF Engine's dispatchRun makes this check and `run` does not: a
    // synthetic org must not spend a paid run on either engine.
    const organization = await this.client.organization.findUnique({
      where: { slug: target.organizationSlug },
      select: {
        owner: { select: { email: true } },
        testModeCreatedAt: true,
      },
    })
    if (
      isTestUser({ email: organization?.owner.email ?? '' }) ||
      organization?.testModeCreatedAt
    ) {
      if (target.source === 'staff') {
        throw new ConflictException(
          'Test campaigns do not start compliance runs.',
        )
      }
      await this.releaseComplianceSetupDispatch(tcrComplianceId, claimTimestamp)
      this.logger.info(
        { campaignId, tcrComplianceId },
        '[TCR Compliance] Skipping compliance_setup agent run for test-user org',
      )
      return null
    }

    const agents = await this.agentsService()
    const input = {
      organizationSlug: target.organizationSlug,
      campaignId,
      tcrComplianceId,
      candidateLastName: target.candidateLastName,
      electionDate: target.electionDate,
    }

    let run: { runId: string } | null = null
    try {
      // One transaction for the run, its job and the pointer: a claim that
      // expired before the write lands rolls the whole thing back, so this
      // engine never leaves an orphaned AgentRun behind the way the PMF
      // Engine's separate write can.
      run = await this.client.$transaction(async (tx) => {
        // Re-writing our own timestamp is a no-op in value and a row lock in
        // effect: a claim that expired while the gate and the site provision
        // ran fails to match here, and a re-claimant blocks until this
        // transaction ends, so the run and the pointer can never disagree.
        if (!(await this.holdEligibleDispatch(target, tx))) return null
        const { runId } = await agents.run(
          COMPLIANCE_SETUP_EXPERIMENT_TYPE,
          input,
          { tx },
        )
        await tx.tcrCompliance.updateMany({
          where: {
            id: tcrComplianceId,
            agenticDispatchAttemptedAt: claimTimestamp,
          },
          data: { agenticRunId: runId },
        })
        return { runId }
      })
    } catch (err) {
      if (target.source === 'kickoff') {
        await this.releaseComplianceSetupDispatch(
          tcrComplianceId,
          claimTimestamp,
        )
      } else if (
        isPrismaError(err, 'P2002') &&
        err.meta?.modelName === 'AgentRun' &&
        err.meta.target === null
      ) {
        const message = err instanceof Error ? err.message : ''
        if (message.includes('Peerly submission is in progress')) {
          throw new ConflictException(PEERLY_SUBMISSION_IN_PROGRESS)
        }
        throw new ConflictException(
          'A Peerly submission is in progress or this campaign is not Pro. ' +
            'Refresh compliance status and try again.',
        )
      } else if (
        err instanceof Error &&
        err.message.includes('Peerly submission is in progress')
      ) {
        throw new ConflictException(PEERLY_SUBMISSION_IN_PROGRESS)
      }
      throw err
    }

    if (!run) {
      if (target.source === 'staff') {
        throw new ConflictException(
          'The compliance dispatch claim expired or filing eligibility changed. ' +
            'Refresh compliance status before retrying.',
        )
      }
      await this.releaseComplianceSetupDispatch(tcrComplianceId, claimTimestamp)
      this.logger.info(
        { campaignId, tcrComplianceId },
        '[TCR Compliance] Claim or filing eligibility changed before dispatch',
      )
    }
    return run
  }

  private async dispatchComplianceSetupToPmf(
    target: Extract<ComplianceSetupDispatchTarget, { source: 'kickoff' }>,
  ): Promise<{ runId: string } | null> {
    const {
      organizationSlug,
      campaignId,
      tcrComplianceId,
      clerkUserId,
      candidateFirstName,
      candidateLastName,
      electionDate,
      isRecovery,
      claimTimestamp,
    } = target
    let run: ExperimentRun | undefined
    try {
      if (!(await this.holdEligibleDispatch(target))) {
        await this.releaseComplianceSetupDispatch(
          tcrComplianceId,
          claimTimestamp,
        )
        return null
      }
      run = await this.experimentRunsService.dispatchRun({
        type: COMPLIANCE_SETUP_EXPERIMENT_TYPE,
        organizationSlug,
        clerkUserId,
        params: {
          campaign_id: campaignId,
          candidate_first_name: candidateFirstName,
          candidate_last_name: candidateLastName,
          clerk_user_id: clerkUserId,
          election_date: electionDate,
          trigger: isRecovery ? 'recovery_resume' : 'initial',
        },
      })
    } catch (err) {
      // Roll back only this caller's claim by matching the exact timestamp we
      // wrote. A TTL re-claimant (caller B, after our call exceeded TTL) will
      // have a different timestamp, so its in-flight claim isn't disturbed.
      // agenticRunId: null guards against clearing a parallel success.
      await this.releaseComplianceSetupDispatch(tcrComplianceId, claimTimestamp)
      throw err
    }

    if (!run) {
      // AGENT_DISPATCH_QUEUE_NAME is unset (preview envs by design — see
      // src/agentExperiments/CLAUDE.md). The misconfiguration is permanent
      // for the lifetime of this env, so retrying is futile. Roll back the
      // claim, log loudly, and complete the job so it doesn't retry into a
      // dead letter.
      await this.releaseComplianceSetupDispatch(tcrComplianceId, claimTimestamp)
      this.logger.error(
        { campaignId, tcrComplianceId },
        '[TCR Compliance] Agent dispatch queue not configured; ' +
          'discarding kickoff ' +
          '(set AGENT_DISPATCH_QUEUE_NAME to enable)',
      )
      return null
    }

    // Stamp the runId scoped to our claim timestamp. If dispatchRun exceeded
    // the TTL and a re-claimant took over and stamped its own runId, this
    // updateMany matches zero rows — we don't clobber the live claim. The
    // orphaned experiment_run row this caller created is RUNNING; if its
    // Fargate task dies it is reconciled to FAILED by the gp-ai ECS
    // task-reaper (there is no time-based stale sweeper in gp-api).
    const stamped = await this.model.updateMany({
      where: {
        id: tcrComplianceId,
        agenticDispatchAttemptedAt: claimTimestamp,
        OR: [{ agenticRunId: null }, { agenticRunId: run.runId }],
      },
      data: { agenticRunId: run.runId },
    })

    if (stamped.count === 0) {
      this.logger.error(
        { campaignId, tcrComplianceId, runId: run.runId },
        '[TCR Compliance] Claim expired before dispatch completed; ' +
          'experiment_run is orphaned; a dead task is reconciled to FAILED ' +
          'by the gp-ai ECS task-reaper',
      )
      return null
    }

    return { runId: run.runId }
  }

  // AgentsService is resolved lazily: this service is provided in
  // CampaignsModule, which does not import AgentsModule, so a constructor
  // injection would only search a module that cannot hold it.
  private async agentsService(): Promise<AgentsService> {
    const { AgentsService: Agents } = await import('@/agents/agents.service.js')
    return this.moduleRef.get(Agents, { strict: false })
  }

  // The dispatch slot on the record: null, or held by a claim older than the
  // TTL. One writer wins, so an at-least-once job, a payment-webhook kickoff
  // and a staff retry cannot dispatch two runs between them.
  async claimComplianceSetupDispatch(
    tcrComplianceId: string,
    options: { requireNoRun?: boolean } = {},
  ): Promise<{ claimed: boolean; claimTimestamp: Date }> {
    const claimTimestamp = new Date()
    const staleBefore = subMinutes(
      claimTimestamp,
      AGENTIC_DISPATCH_CLAIM_TTL_MINUTES,
    )
    const claim = await this.model.updateMany({
      where: {
        id: tcrComplianceId,
        ...(options.requireNoRun !== false && { agenticRunId: null }),
        OR: [
          { agenticDispatchAttemptedAt: null },
          { agenticDispatchAttemptedAt: { lt: staleBefore } },
        ],
      },
      data: { agenticDispatchAttemptedAt: claimTimestamp },
    })
    return { claimed: claim.count > 0, claimTimestamp }
  }

  // Frees the slot this caller took, scoped to its own timestamp: a TTL
  // re-claimant wrote a different one, so its in-flight claim is untouched.
  async releaseComplianceSetupDispatch(
    tcrComplianceId: string,
    claimTimestamp: Date,
    options: { requireNoRun?: boolean } = {},
  ): Promise<void> {
    await this.model.updateMany({
      where: {
        id: tcrComplianceId,
        agenticDispatchAttemptedAt: claimTimestamp,
        ...(options.requireNoRun !== false && { agenticRunId: null }),
      },
      data: { agenticDispatchAttemptedAt: null },
    })
  }

  // Is a compliance_setup run live on either engine for this campaign? Read
  // from BOTH tables rather than switching on `runsOnGpApi`: a flip's revert
  // restores the other engine, and a gate that saw one table would find no run
  // for a campaign that has one and dispatch a duplicate paid run
  // (docs/adr/2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md).
  //
  // Live means "a run that will still do work": the PMF Engine's QUEUED,
  // RUNNING and AWAITING_RESUME, gp-api's queued and running. A PMF Engine
  // SUPERSEDED row shares the id its successor took over, so its successor's
  // own row is the one to find. On gp-api the filing moves to the new run,
  // and the superseded predecessor no longer owns any work.
  async findLiveComplianceSetupRun({
    organizationSlug,
    campaignId,
    exceptRunId,
  }: {
    organizationSlug: string
    campaignId: number
    exceptRunId?: string
  }): Promise<string | null> {
    const [agentRun, experimentRun] = await Promise.all([
      this.client.agentRun.findFirst({
        where: {
          organizationSlug,
          agentName: COMPLIANCE_SETUP_EXPERIMENT_TYPE,
          status: {
            in: [AgentRunStatus.queued, AgentRunStatus.running],
          },
          input: { path: ['campaignId'], equals: campaignId },
          ...(exceptRunId && { id: { not: exceptRunId } }),
        },
        orderBy: { createdAt: Prisma.SortOrder.desc },
        select: { id: true },
      }),
      this.client.experimentRun.findFirst({
        where: {
          organizationSlug,
          experimentType: COMPLIANCE_SETUP_EXPERIMENT_TYPE,
          status: {
            in: [
              ExperimentRunStatus.QUEUED,
              ExperimentRunStatus.RUNNING,
              ExperimentRunStatus.AWAITING_RESUME,
            ],
          },
          OR: [
            { params: { path: ['campaign_id'], equals: campaignId } },
            { params: { path: ['campaignId'], equals: campaignId } },
          ],
          ...(exceptRunId && { runId: { not: exceptRunId } }),
        },
        orderBy: { createdAt: Prisma.SortOrder.desc },
        select: { runId: true },
      }),
    ])

    return agentRun?.id ?? experimentRun?.runId ?? null
  }

  // The newest run of this campaign on either engine, in the shared vocabulary
  // below. Used to tell "the pointer names a dead predecessor" from "its
  // successor already finished" for rows that predate ownership transfer.
  async findLatestComplianceSetupRun({
    organizationSlug,
    campaignId,
  }: {
    organizationSlug: string
    campaignId: number
  }): Promise<ComplianceSetupRunRef | null> {
    const [agentRun, experimentRun] = await Promise.all([
      this.client.agentRun.findFirst({
        where: {
          organizationSlug,
          agentName: COMPLIANCE_SETUP_EXPERIMENT_TYPE,
          input: { path: ['campaignId'], equals: campaignId },
        },
        orderBy: { createdAt: Prisma.SortOrder.desc },
        select: { id: true, status: true, createdAt: true },
      }),
      this.client.experimentRun.findFirst({
        where: {
          organizationSlug,
          experimentType: COMPLIANCE_SETUP_EXPERIMENT_TYPE,
          params: { path: ['campaign_id'], equals: campaignId },
        },
        orderBy: { createdAt: Prisma.SortOrder.desc },
        select: { runId: true, status: true, createdAt: true },
      }),
    ])

    const fromAgent: ComplianceSetupRunRef | null = agentRun
      ? {
          runId: agentRun.id,
          engine: 'gp_api',
          stage: AGENT_RUN_STAGE[agentRun.status],
          createdAt: agentRun.createdAt,
        }
      : null
    const fromExperiment: ComplianceSetupRunRef | null = experimentRun
      ? {
          runId: experimentRun.runId,
          engine: 'pmf',
          stage: PMF_RUN_STAGE[experimentRun.status],
          createdAt: experimentRun.createdAt,
        }
      : null

    if (!agentRun) return fromExperiment
    if (!experimentRun) return fromAgent
    return isAfter(agentRun.createdAt, experimentRun.createdAt)
      ? fromAgent
      : fromExperiment
  }

  // One run's row, whichever engine wrote it, in one shared vocabulary. An id
  // cannot exist in both tables, so this is a union rather than a preference.
  async findComplianceSetupRunById(
    runId: string,
  ): Promise<ComplianceSetupRunRef | null> {
    const [agentRun, experimentRun] = await Promise.all([
      this.client.agentRun.findUnique({
        where: { id: runId },
        select: { id: true, status: true },
      }),
      this.client.experimentRun.findUnique({
        where: { runId },
        select: { runId: true, status: true },
      }),
    ])

    if (agentRun) {
      return {
        runId: agentRun.id,
        engine: 'gp_api',
        stage: AGENT_RUN_STAGE[agentRun.status],
      }
    }
    if (experimentRun) {
      return {
        runId: experimentRun.runId,
        engine: 'pmf',
        stage: PMF_RUN_STAGE[experimentRun.status],
      }
    }
    return null
  }

  async delete(id: string) {
    return this.model.delete({
      where: { id },
    })
  }

  async checkTcrRegistrationStatus(peerlyIdentityId: string) {
    const record = await this.model.findFirstOrThrow({
      where: { peerlyIdentityId },
      include: {
        campaign: true,
      },
    })
    const { campaign } = record
    if (record.internalTestingAt) {
      return Boolean(record.status === TcrComplianceStatus.approved)
    }
    let useCases: PeerlyIdentityUseCase[]
    try {
      useCases =
        (await this.peerlyIdentityService.getIdentityUseCases(
          peerlyIdentityId,
          campaign,
        )) || []
    } catch (error) {
      if (error instanceof NotFoundException) {
        return false
      }
      throw error
    }

    const useCase = useCases.find(({ usecase }) => usecase === PEERLY_USECASE)
    return Boolean(useCase?.activated)
  }

  async resendCampaignVerifyPin(campaign: Campaign): Promise<void> {
    const tcrCompliance = await this.fetchByCampaignId(campaign.id)
    if (!tcrCompliance) {
      throw new NotFoundException(
        'TCR compliance does not exist for this campaign',
      )
    }
    if (tcrCompliance.internalTestingAt) {
      throw new ConflictException(
        'PIN resend is not available for test organizations',
      )
    }
    if (!tcrCompliance.peerlyIdentityId) {
      throw new UnprocessableEntityException(
        'The Campaign Verify request has not been submitted yet, so there ' +
          'is no PIN to resend.',
      )
    }

    // CV only resends once the request is APPROVED (PIN issued) and rejects a
    // resend after VERIFIED (PIN already consumed); pre-checking the live
    // status turns those into actionable 4xxs instead of an opaque 502.
    const { status } =
      await this.peerlyIdentityService.retrieveCampaignVerifyDetails(
        tcrCompliance.peerlyIdentityId,
        campaign,
      )
    if (status === PeerlyCvVerificationStatus.VERIFIED) {
      throw new ConflictException(
        'The PIN has already been entered and verified for this campaign.',
      )
    }
    if (status !== PeerlyCvVerificationStatus.APPROVED) {
      throw new UnprocessableEntityException(
        `Campaign Verify has not issued a PIN yet (status: ` +
          `${status ?? 'none'}). A PIN can only be resent once the ` +
          'verification request is approved.',
      )
    }

    await this.peerlyIdentityService.resendCampaignVerifyPin(
      tcrCompliance.peerlyIdentityId,
      campaign,
    )
    this.trackCompliancePinResent(campaign, tcrCompliance.peerlyIdentityId)
  }

  // Segment event: telemetry only (HubSpot surfaces staff resend activity on
  // the contact) — fire-and-forget so a Segment hiccup can never fail the
  // admin's request.
  private trackCompliancePinResent(
    campaign: Campaign,
    peerlyIdentityId: string | null,
  ) {
    void this.analytics
      .track(campaign.userId, EVENTS.Outreach.CompliancePinResent, {
        triggered_by: 'admin',
        ...(peerlyIdentityId ? { peerly_identity_id: peerlyIdentityId } : {}),
        ...(campaign.data.hubspotId
          ? { company_hubspot_id: campaign.data.hubspotId }
          : {}),
      })
      .catch(() => undefined)
  }

  async retrieveCampaignVerifyToken(
    pin: string,
    { peerlyIdentityId, internalTestingAt }: TcrCompliance,
  ) {
    // Test-org rows have no real Peerly identity; return the bypass token so
    // the submit-cv-pin flow can complete without touching Peerly.
    if (internalTestingAt) {
      return INTERNAL_TESTING_CV_TOKEN
    }
    if (!peerlyIdentityId) {
      throw new BadRequestException(
        'TCR compliance does not have a Peerly identity ID',
      )
    }
    const record = await this.model.findFirstOrThrow({
      where: { peerlyIdentityId },
      include: {
        campaign: { include: { user: true } },
      },
    })
    const { campaign } = record
    // A PIN can only be consumed once: verify_pin rejects an already-VERIFIED
    // CV as an invalid PIN. If an earlier attempt verified the PIN but a
    // downstream Peerly step threw (stranding the record at `submitted`),
    // re-verifying would dead-end the retry with "Invalid PIN". When the CV is
    // already VERIFIED the candidate has proven control, so skip the re-check
    // and mint the token so the retry can finish the flow. The enriched read
    // (same retrieve_cv call as the status-only variant) also carries the PIN
    // delivery channel for the detection below.
    const details =
      await this.peerlyIdentityService.retrieveCampaignVerifyDetails(
        peerlyIdentityId,
        campaign,
      )
    if (details.status !== PeerlyCvVerificationStatus.VERIFIED) {
      // APPROVED is the only state in which a PIN actually exists. REQUESTED,
      // IN_REVIEW, REJECTED and null all mean CampaignVerify never issued one,
      // so forwarding the candidate's guess to verify_pin can only come back
      // rejected — which we then reported as "that PIN didn't match", sending
      // them into an unwinnable retry loop (ENG-10866).
      if (details.status !== PeerlyCvVerificationStatus.APPROVED) {
        throw new CampaignVerifyPinNotIssuedException()
      }
      const pinIsValid =
        await this.peerlyIdentityService.verifyCampaignVerifyPin(
          peerlyIdentityId,
          pin,
          campaign,
        )
      if (!pinIsValid) {
        throw new UnprocessableEntityException('Invalid PIN')
      }
    }

    // The CV is VERIFIED here either way (observed live or via a successful
    // verify_pin). Stamp the persisted mirror so runUnsubmittedUsecaseSweep's
    // persisted-status filter picks the record up without waiting for the
    // next CV status scan. Any live cvInReviewEscalatedAt claim implies the
    // stored status was IN_REVIEW, so clearing it here is the same
    // leaving-the-state reset the scan performs.
    await this.model.updateMany({
      where: {
        peerlyIdentityId,
        NOT: { peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED },
      },
      data: {
        peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        peerlyCvStatusChangedAt: new Date(),
        cvInReviewEscalatedAt: null,
      },
    })

    // The VERIFIED stamp above removes the record from the CV scan's poll
    // set, so a candidate who enters their PIN between scans would otherwise
    // never get pinDeliveryMethod recorded or the CompliancePinSent event
    // fired. Run detection off the read this path already made (no extra
    // Peerly call); the status passed is the post-verify truth. Detached +
    // best-effort — Segment/HubSpot must not fail or slow the PIN entry, and
    // the atomic pinSentDetectedAt claim makes a re-run safe.
    void this.applyCvDetection(record, campaign, {
      status: PeerlyCvVerificationStatus.VERIFIED,
      pinDelivery: details.pinDelivery,
    }).catch((err: Error) =>
      this.logger.error(
        { err, tcrComplianceId: record.id },
        '[TCR Compliance] PIN-delivery detection failed after PIN entry; ' +
          'the record has left the CV scan poll set so the PIN Sent event ' +
          'may never fire for it',
      ),
    )

    return await this.peerlyIdentityService.createCampaignVerifyToken(
      peerlyIdentityId,
      campaign,
    )
  }

  async submitCampaignVerifyToken(
    tcrCompliance: TcrCompliance,
    campaignVerifyToken: string,
  ) {
    // Synthetic rows hold the bypass token, never a real Peerly PIN; posting
    // it to the brand would send a fake token to the vendor.
    if (tcrCompliance.internalTestingAt) {
      return undefined
    }
    return this.peerlyIdentityService.submitCampaignVerifyTokenToBrand(
      tcrCompliance,
      campaignVerifyToken,
    )
  }
}
