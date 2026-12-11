import { Resolver } from 'node:dns/promises'
import { Injectable } from '@nestjs/common'
import {
  differenceInBusinessDays,
  differenceInCalendarDays,
  isBefore,
  isValid,
  parseISO,
  startOfDay,
  subDays,
  subHours,
  subMinutes,
} from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import {
  Campaign,
  Domain,
  Prisma,
  TcrCompliance,
  TcrComplianceStatus,
  Website,
  WebsiteStatus,
} from '../../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { SlackService } from '../../../vendors/slack/services/slack.service'
import { CrmCampaignsService } from '../../services/crmCampaigns.service'
import {
  SlackChannel,
  SlackMessageBlock,
  SlackMessageType,
} from '../../../vendors/slack/slackService.types'
import {
  TenDlcStatusBucketKeySchema,
  TenDlcStatusEntry,
  TenDlcStatusSnapshot,
} from '@goodparty_org/contracts'
import {
  DateFormats,
  EASTERN_TIMEZONE,
  formatDate,
} from '../../../shared/util/date.util'
import { PeerlyCvVerificationStatus } from '../../../vendors/peerly/peerly.types'
import {
  PEERLY_PROFILE_STATUS_PENDING,
  PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE,
} from '../../../vendors/peerly/services/peerly.const'
import { wouldBePublishableAfterFallbacks } from '../../../websites/services/websites.service'
import { PEERLY_BILLING_BLOCK_COOLDOWN_MINUTES } from './campaignTcrCompliance.service'
import { findComplianceRunStores } from '../../../shared/util/complianceRuns.util'
import { REGISTRANT_STAMPING_UNIVERSAL_FROM } from './complianceState.service'
// Internal staff/test records would page as real incidents — exclude them.
import { INTERNAL_EMAIL_SUFFIXES } from '../../../users/util/users.util'

// A Pro record still `submitted` with no Peerly identity this long after its
// agent kickoff is stuck: every automated path (in-run retries, resume sweep
// to the 5-attempt cap) has long since finished, and nothing else retries a
// terminally FAILED run (campaign 304314 sat unnoticed for 8 days).
const STUCK_SUBMISSION_MIN_AGE_HOURS = 24

// A minted identity whose PIN hasn't been entered after this long is a
// candidate-side stall, not a system failure — reported as a nudge section.
const AWAITING_PIN_NUDGE_DAYS = 7

// Slack hard-rejects a message whose section text exceeds 3000 chars, and a
// rejected post retries into the same failure — so truncate by character
// budget (with headroom for the "…and N more" marker), never by row count.
const SECTION_TEXT_BUDGET = 2800

// A just-bought domain legitimately reads NXDOMAIN until the TLD zone
// publishes its delegation, so the registry-hold sweep only looks at domains
// old enough for propagation to be long finished.
const DOMAIN_DNS_GRACE_HOURS = 24

// A registry hold (e.g. Radix's serverHold — its automated "Suspicious
// Pattern" screening pulled three live vote-*-nov-2026.site candidate
// domains out of DNS on 2026-09-09) removes the delegation itself, so the
// signature is NXDOMAIN/no-NS on a domain the registrar confirms as bought.
// Only these codes prove the delegation is gone; anything else (timeout,
// SERVFAIL) is resolver noise, and reporting on it would mark the whole
// fleet dark during a resolver outage.
const DNS_NO_DELEGATION_CODES = new Set(['ENOTFOUND', 'ENODATA'])

const DNS_SWEEP_BATCH_SIZE = 10
const DNS_LOOKUP_TIMEOUT_MS = 3000

// Case 1 (ENG-10795): an identity minted but its CV never shows a status is a
// submission dropped between GoodParty and Peerly — our-side pipeline fault,
// not a candidate-side stall. CV creates the request at `Requested` status
// synchronously on submission (confirmed with Peerly/Nate, 2026-08-17), so a
// still-null peerlyCvStatus one full CV-scan cycle (12h) plus margin after
// submission means the twice-daily scan observed a genuine absence — not
// that the status hasn't propagated yet.
const CV_NEVER_REACHED_MIN_AGE_HOURS = 13

// Case 3a (ENG-10795): PIN entered (CV VERIFIED) but the profile is still
// `pending` well past a nightly cycle — verify_pin -> token -> approve
// normally completes in seconds, so this means we never minted/attached the
// CV token or never called /approve. The floor requires the pair to have
// been observed on two consecutive nightly polls, filtering out records
// still mid-PIN-flow. It sits below 24h because `now` is captured before
// the poll stamps `peerlyProfileStatusChangedAt`: a full-day floor would
// leave last night's stamp seconds too young tonight and delay the flag to
// the third night.
const PROFILE_STALL_MIN_AGE_HOURS = 20

// Cases 2 and 3b (ENG-10796): James at Peerly agreed we escalate these
// Peerly-side stalls directly into the shared Slack Connect channel once
// past this business-day floor (weekends must not count — Peerly doesn't
// work CV/finalize queues over the weekend either).
const VENDOR_ESCALATION_BUSINESS_DAY_THRESHOLD = 3

// The suffix predicates must be OR'd inside the NOT. Prisma reads a bare
// `NOT: [a, b]` as NOT(a AND b), and no address ends with both suffixes, so
// that form is always true and excludes nobody.
export const reportableCampaign = {
  isPro: true,
  user: {
    NOT: {
      OR: INTERNAL_EMAIL_SUFFIXES.map((suffix) => ({
        email: { endsWith: suffix, mode: Prisma.QueryMode.insensitive },
      })),
    },
  },
  organization: { testModeCreatedAt: null },
}

// Excludes only *actively* billing-blocked records — they render in their own
// section, so listing them elsewhere would double-count the stuck total. The
// null branch must be explicit: Prisma compiles `NOT: { gte }` to bare SQL
// `NOT(col >= $1)`, which evaluates NULL — not true — for the never-blocked
// rows that are almost the whole table, so that form silently emptied every
// query carrying it and no case-1/2/3a/3b alert or vendor escalation ever
// fired (christine-silva 326777, Sep 2026).
export const notActivelyBillingBlocked = (
  now: Date,
): Prisma.TcrComplianceWhereInput => ({
  OR: [
    { peerlyBillingBlockedAt: null },
    {
      peerlyBillingBlockedAt: {
        lt: subMinutes(now, PEERLY_BILLING_BLOCK_COOLDOWN_MINUTES),
      },
    },
  ],
})

// Post-election a stuck or rejected registration is no longer actionable, so
// the triage surfaces skip it; relisting finished campaigns nightly buried new
// cases. Rows are untouched. Missing/invalid election dates stay listed so the
// filter can't over-exclude.
const electionHasPassed = (campaign: Campaign, now: Date) => {
  const electionDate = campaign.details.electionDate
  if (!electionDate || !isValid(parseISO(electionDate))) return false
  return isBefore(parseISO(electionDate), startOfDay(now))
}

type RecordWithCampaign = TcrCompliance & { campaign: Campaign }

type DomainWithCampaign = Domain & {
  website: Website & { campaign: Campaign }
}

type ReportSection = {
  title: string
  lines: string[]
}

const mrkdwnSection = (text: string): SlackMessageBlock => ({
  type: SlackMessageType.SECTION,
  text: { type: SlackMessageType.MRKDWN, text },
})

const sectionToBlock = ({ title, lines }: ReportSection): SlackMessageBlock => {
  const header = `*${title} (${lines.length})*`
  const shown: string[] = []
  let used = header.length
  for (const line of lines) {
    if (used + line.length + 1 > SECTION_TEXT_BUDGET) {
      break
    }
    shown.push(line)
    used += line.length + 1
  }
  const hidden = lines.length - shown.length
  const body = hidden > 0 ? [...shown, `_…and ${hidden} more_`] : shown
  return mrkdwnSection(`${header}\n${body.join('\n')}`)
}

const campaignRef = (record: RecordWithCampaign) =>
  `• ${record.campaign.slug} (campaign ${record.campaignId})`

// Internal channel, so campaign slug/ID (useful for triage) is fine here —
// unlike vendorEscalationMessage below, which is read by Peerly.
const internalStallAlertMessage = ({
  record,
  caseLabel,
  detail,
}: {
  record: RecordWithCampaign
  caseLabel: string
  detail: string
}) =>
  `*10DLC stalled registration — ${caseLabel} (one-time alert)*\n` +
  `${campaignRef(record)}\n` +
  `Peerly identity: ${record.peerlyIdentityId}\n` +
  `${detail}\n` +
  'This is an engineering bug on our side — needs a one-time fix, not a nightly nudge.'

// Cases 2 and 3b (ENG-10796) are fetched by two callers — the nightly
// report's mirror sections and the weekday vendor-escalation job — so the
// where clauses live here once and the two can't drift. Case 2: CV stuck
// IN_REVIEW (CampaignVerify can't reach the election authority). Case 3b:
// CV VERIFIED but the brand profile is stuck waiting_to_finalize. Both
// exclude actively billing-blocked records (they list under their own
// report section), and both key on the *ChangedAt stamp the CV status
// scan's poll write sets — the business-day floor is applied in code by
// each caller, since date-fns business-day math can't live in a where
// clause.
const inReviewStallWhere = (now: Date): Prisma.TcrComplianceWhereInput => ({
  campaign: reportableCampaign,
  peerlyIdentityId: { not: null },
  AND: [notActivelyBillingBlocked(now)],
  status: {
    in: [TcrComplianceStatus.submitted, TcrComplianceStatus.pending],
  },
  peerlyCvStatus: PeerlyCvVerificationStatus.IN_REVIEW,
  peerlyCvStatusChangedAt: { not: null },
})

const waitingToFinalizeStallWhere = (
  now: Date,
): Prisma.TcrComplianceWhereInput => ({
  campaign: reportableCampaign,
  peerlyIdentityId: { not: null },
  AND: [notActivelyBillingBlocked(now)],
  status: {
    in: [TcrComplianceStatus.submitted, TcrComplianceStatus.pending],
  },
  peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
  peerlyProfileStatus: PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE,
  peerlyProfileStatusChangedAt: { not: null },
})

// Vendor-appropriate content only: identity ID + committee name is enough
// for Peerly to look up the record — no candidate email/phone, no internal
// campaign IDs, no gp-admin links. The <!here> only notifies because the
// escalation job posts during business hours (11am ET, weekdays) — don't
// move it back onto the midnight report.
const vendorEscalationMessage = ({
  record,
  stateLabel,
  since,
  now,
  ask,
}: {
  record: RecordWithCampaign
  stateLabel: string
  since: Date
  now: Date
  ask: string
}) =>
  `<!here> *10DLC vendor escalation*\n` +
  `Peerly identity: ${record.peerlyIdentityId}\n` +
  `Committee: ${record.committeeName}\n` +
  `${stateLabel} since ${formatDate(since, DateFormats.usDate)} ` +
  `(${differenceInBusinessDays(now, since)} business days).\n` +
  `Ask: ${ask}`

@Injectable()
export class Nightly10DlcReportService extends createPrismaBase(
  MODELS.TcrCompliance,
) {
  constructor(
    private readonly slack: SlackService,
    private readonly crmCampaigns: CrmCampaignsService,
  ) {
    super()
  }

  // The nightly10DlcReport schedule's worker (src/jobs/jobs.registry.ts).
  // A failed Slack post throws, so the job retries instead of silently
  // skipping the night.
  async runNightlyReport(): Promise<void> {
    // Deliberately prod-only, NOT VENDOR_CRONS_ENABLED: this posts to
    // bot-10dlc-compliance, and from a mock env would ping Peerly's staff about
    // mock identities.
    if (process.env.OTEL_SERVICE_ENVIRONMENT !== 'prod') {
      return
    }
    const reportDate = formatInTimeZone(
      new Date(),
      EASTERN_TIMEZONE,
      DateFormats.isoDate,
    )
    if (!(await this.handleNightlyReport({ reportDate }))) {
      throw new Error('10DLC nightly report: Slack post failed')
    }
  }

  // The peerlyVendorEscalation schedule's worker. Posts land in Peerly's
  // business hours, so the <!here> in the shared channel reaches someone.
  async runVendorEscalations(): Promise<void> {
    // Deliberately prod-only, NOT VENDOR_CRONS_ENABLED: it @here-pings Peerly's
    // shared Slack Connect channel, which a mock env must never do.
    if (process.env.OTEL_SERVICE_ENVIRONMENT !== 'prod') {
      return
    }
    const escalationDate = formatInTimeZone(
      new Date(),
      EASTERN_TIMEZONE,
      DateFormats.isoDate,
    )
    await this.handleVendorEscalations({ escalationDate })
  }

  // Re-fetches the case-2/3b populations with fresh state rather than
  // reusing the midnight report's — a record the morning CV scan already
  // moved must not ping the vendor. A failed post rolls its claim back
  // inside the escalate methods, so the retry unit is the next weekday run,
  // not a job retry.
  async handleVendorEscalations({
    escalationDate,
  }: {
    escalationDate: string
  }): Promise<void> {
    const now = new Date()
    const [inReviewStalled, waitingToFinalizeStalled] = await Promise.all([
      this.model.findMany({
        where: inReviewStallWhere(now),
        include: { campaign: true },
      }),
      this.model.findMany({
        where: waitingToFinalizeStallWhere(now),
        include: { campaign: true },
      }),
    ])
    const inReviewToEscalate = inReviewStalled.filter(
      (
        record,
      ): record is RecordWithCampaign & {
        peerlyCvStatusChangedAt: Date
      } =>
        record.peerlyCvStatusChangedAt !== null &&
        differenceInBusinessDays(now, record.peerlyCvStatusChangedAt) >
          VENDOR_ESCALATION_BUSINESS_DAY_THRESHOLD,
    )
    const waitingToFinalizeToEscalate = waitingToFinalizeStalled.filter(
      (
        record,
      ): record is RecordWithCampaign & {
        peerlyProfileStatusChangedAt: Date
      } =>
        record.peerlyProfileStatusChangedAt !== null &&
        differenceInBusinessDays(now, record.peerlyProfileStatusChangedAt) >
          VENDOR_ESCALATION_BUSINESS_DAY_THRESHOLD,
    )
    await this.escalateInReviewStalls(inReviewToEscalate, now)
    await this.escalateWaitingToFinalizeStalls(waitingToFinalizeToEscalate, now)
    this.logger.info(
      {
        escalationDate,
        inReview: inReviewToEscalate.length,
        waitingToFinalize: waitingToFinalizeToEscalate.length,
      },
      '[10DLC vendor escalation] Escalation pass complete',
    )
  }

  // One collection pass over every bucket the nightly report renders, shared
  // verbatim with the gp-admin 10DLC status page (getAdminStatusSnapshot) so
  // the two can't drift. Pure read: no Slack posts, no escalation claims —
  // those stay in handleNightlyReport and the escalation job.
  //
  // awaitingPinFloorDays is the one knob the two consumers disagree on: the
  // report nudges staff only once a PIN has sat >7d, while the admin page
  // lists every issued PIN so staff can find-and-resend before the nudge
  // window (close to an election, candidates ask within days — ENG-11210).
  // It floors only the awaiting-PIN bucket; cvUnissued keeps the nudge
  // window on both surfaces.
  async collectStatusSnapshot(
    now: Date,
    { awaitingPinFloorDays = AWAITING_PIN_NUDGE_DAYS } = {},
  ) {
    const proOnly = { campaign: reportableCampaign }
    const billingBlockScope = notActivelyBillingBlocked(now)

    // The report no longer polls Peerly itself — the twice-daily CV status
    // scan (cvStatusPoll.service.ts) owns every scheduled retrieve_cv and
    // getProfile read, so the sections below run off columns at most ~4h
    // stale (last scan slot 8pm ET, report at midnight ET). All the
    // section floors are ≥13h, so the staleness is immaterial.
    const [
      allStuckSubmissions,
      allErrorRecords,
      allRejectedRecords,
      allBillingBlocked,
      allStuckDomains,
      allAgingCvInFlight,
      allNeverReachedCv,
      allProfileStalled,
      allInReviewStalled,
      allWaitingToFinalizeStalled,
      allDeferredDispatchCandidates,
      allLiveDomainCandidates,
    ] = await Promise.all([
      this.model.findMany({
        where: {
          ...proOnly,
          status: TcrComplianceStatus.submitted,
          peerlyIdentityId: null,
          kickoffSentAt: { lt: subHours(now, STUCK_SUBMISSION_MIN_AGE_HOURS) },
        },
        include: { campaign: true },
        orderBy: { kickoffSentAt: Prisma.SortOrder.asc },
      }),
      this.model.findMany({
        where: { ...proOnly, status: TcrComplianceStatus.error },
        include: { campaign: true },
      }),
      this.model.findMany({
        where: { ...proOnly, status: TcrComplianceStatus.rejected },
        include: { campaign: true },
      }),
      this.model.findMany({
        where: {
          ...proOnly,
          peerlyBillingBlockedAt: {
            gte: subMinutes(now, PEERLY_BILLING_BLOCK_COOLDOWN_MINUTES),
          },
        },
        include: { campaign: true },
      }),
      this.client.domain.findMany({
        where: {
          registrantVerifiedAt: null,
          createdAt: { gte: REGISTRANT_STAMPING_UNIVERSAL_FROM },
          website: {
            campaign: {
              ...reportableCampaign,
              tcrCompliance: {
                status: TcrComplianceStatus.submitted,
                peerlyIdentityId: null,
              },
            },
          },
        },
        include: { website: { include: { campaign: true } } },
      }),
      this.model.findMany({
        where: {
          ...proOnly,
          status: TcrComplianceStatus.submitted,
          peerlyIdentityId: { not: null },
          // Split below into the two sections these statuses actually mean.
          // Only APPROVED implies a PIN went out; REQUESTED and IN_REVIEW mean
          // CampaignVerify is still reviewing, and nudging those candidates
          // walked them into a PIN box with no PIN behind it (ENG-10866). A
          // null CV status belongs to the case-1 failure section; VERIFIED is
          // the opposite end (PIN already entered — a stall there is case 3a);
          // REJECTED/WITHDRAWN land in the rejected section.
          peerlyCvStatus: {
            in: [
              PeerlyCvVerificationStatus.APPROVED,
              PeerlyCvVerificationStatus.REQUESTED,
              PeerlyCvVerificationStatus.IN_REVIEW,
            ],
          },
          // Coarse floor only: a record created less than the window ago
          // cannot have been waiting longer than it, so this can never
          // over-exclude. It has to be the smaller of the two sections'
          // windows, since both populate from this one query; the precise
          // clock is applied per section in code below — the two sections
          // measure different things, and the `updatedAt` this filter used
          // to key off is bumped by *any* write to the row (including the
          // nightly poll's own status write), which silently reset the age.
          createdAt: {
            lt: subDays(
              now,
              Math.min(awaitingPinFloorDays, AWAITING_PIN_NUDGE_DAYS),
            ),
          },
        },
        include: { campaign: true },
      }),
      // Case 1: identity minted, submitted 3+ days ago, live CV status still
      // null. Disjoint from "Submission never completed" above (that section
      // is peerlyIdentityId: null — never even reached Peerly; this one has
      // an identity but an empty CV) — don't merge them.
      this.model.findMany({
        where: {
          ...proOnly,
          status: TcrComplianceStatus.submitted,
          peerlyIdentityId: { not: null },
          peerlyCvStatus: null,
          // An actively billing-blocked record already appears in the
          // billingBlocked section — exclude it here to avoid
          // double-counting it in the stuck total (mirrors case 3a).
          AND: [billingBlockScope],
          OR: [
            {
              peerlySubmissionStartedAt: {
                lt: subHours(now, CV_NEVER_REACHED_MIN_AGE_HOURS),
              },
            },
            {
              peerlySubmissionStartedAt: null,
              createdAt: { lt: subHours(now, CV_NEVER_REACHED_MIN_AGE_HOURS) },
            },
          ],
        },
        include: { campaign: true },
      }),
      // Case 3a: CV VERIFIED (PIN entered) but the profile has sat at
      // `pending` since the prior nightly poll — the token/approve step never
      // completed on our side.
      this.model.findMany({
        where: {
          ...proOnly,
          peerlyIdentityId: { not: null },
          // An *actively* billing-blocked record (within the cooldown
          // window) already has its own section; listing it here too would
          // double-count it in the stuck total. Records whose block is older
          // than the cooldown are not in that section and must not be
          // excluded here.
          AND: [billingBlockScope],
          status: {
            in: [TcrComplianceStatus.submitted, TcrComplianceStatus.pending],
          },
          peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
          peerlyProfileStatus: PEERLY_PROFILE_STATUS_PENDING,
          peerlyProfileStatusChangedAt: {
            lt: subHours(now, PROFILE_STALL_MIN_AGE_HOURS),
          },
        },
        include: { campaign: true },
      }),
      // Case 2 (ENG-10796): CV stuck IN_REVIEW — fetched here only for the
      // mirror sections; the weekday escalation job posts to the vendor.
      this.model.findMany({
        where: inReviewStallWhere(now),
        include: { campaign: true },
      }),
      // Case 3b (ENG-10796): profile stuck waiting_to_finalize — mirror
      // sections only, same split as case 2.
      this.model.findMany({
        where: waitingToFinalizeStallWhere(now),
        include: { campaign: true },
      }),
      // Dispatch deferred (ENG-10859): the kickoff gate leaves kickoffSentAt
      // null when the candidate profile can't pass the publish gate, so
      // these records match no other section (the stuck-submission filter's
      // `kickoffSentAt: { lt: ... }` never matches null). Whether the
      // profile is still incomplete is decided in code below — content
      // lives on the website relation, not in a Prisma-filterable column.
      this.model.findMany({
        where: {
          ...proOnly,
          status: TcrComplianceStatus.submitted,
          peerlyIdentityId: null,
          kickoffSentAt: null,
          createdAt: { lt: subHours(now, STUCK_SUBMISSION_MIN_AGE_HOURS) },
        },
        include: {
          campaign: {
            include: {
              user: true,
              campaignPositions: { include: { topIssue: true } },
              website: true,
            },
          },
        },
        orderBy: { createdAt: Prisma.SortOrder.asc },
      }),
      // Registry-hold sweep candidates: domains we believe are bought and
      // serving a published site. Disjoint from "Domain purchase never
      // completed" by construction — a post-cutoff row with no
      // registrantVerifiedAt is a purchase failure, and only that section
      // may list it; pre-cutoff legacy rows never got the stamp (see the
      // legacy-domain gotcha in this dir's AGENTS.md) so they qualify by
      // age instead.
      this.client.domain.findMany({
        where: {
          createdAt: { lt: subHours(now, DOMAIN_DNS_GRACE_HOURS) },
          OR: [
            { registrantVerifiedAt: { not: null } },
            { createdAt: { lt: REGISTRANT_STAMPING_UNIVERSAL_FROM } },
          ],
          website: {
            status: WebsiteStatus.published,
            campaign: reportableCampaign,
          },
        },
        include: { website: { include: { campaign: true } } },
      }),
    ])

    const active = <T extends { campaign: Campaign }>(records: T[]) =>
      records.filter((record) => !electionHasPassed(record.campaign, now))
    const activeDomains = <T extends { website: { campaign: Campaign } }>(
      domains: T[],
    ) =>
      domains.filter(
        (domain) => !electionHasPassed(domain.website.campaign, now),
      )
    const stuckSubmissions = active(allStuckSubmissions)
    const errorRecords = active(allErrorRecords)
    const rejectedRecords = active(allRejectedRecords)
    const billingBlocked = active(allBillingBlocked)
    const stuckDomains = activeDomains(allStuckDomains)
    const agingCvInFlight = active(allAgingCvInFlight)
    const neverReachedCv = active(allNeverReachedCv)
    const profileStalled = active(allProfileStalled)
    const inReviewStalled = active(allInReviewStalled)
    const waitingToFinalizeStalled = active(allWaitingToFinalizeStalled)
    const deferredDispatchCandidates = active(allDeferredDispatchCandidates)
    // A dark domain after the campaign's election is the expected lifecycle
    // (renewals stop, the registrar drops it into redemption), not a registry
    // hold — five expired post-election domains flooded the 2026-09-25
    // report with false serverHold leads.
    const liveDomainCandidates = activeDomains(allLiveDomainCandidates)

    const heldDomains =
      await this.sweepDomainsWithoutDelegation(liveDomainCandidates)

    // Business-day floor applied in code (see comment above) — restricted to
    // the same in-flight population the queries above already scoped.
    const inReviewToEscalate = inReviewStalled.filter(
      (
        record,
      ): record is RecordWithCampaign & {
        peerlyCvStatusChangedAt: Date
      } =>
        record.peerlyCvStatusChangedAt !== null &&
        differenceInBusinessDays(now, record.peerlyCvStatusChangedAt) >
          VENDOR_ESCALATION_BUSINESS_DAY_THRESHOLD,
    )
    const waitingToFinalizeToEscalate = waitingToFinalizeStalled.filter(
      (
        record,
      ): record is RecordWithCampaign & {
        peerlyProfileStatusChangedAt: Date
      } =>
        record.peerlyProfileStatusChangedAt !== null &&
        differenceInBusinessDays(now, record.peerlyProfileStatusChangedAt) >
          VENDOR_ESCALATION_BUSINESS_DAY_THRESHOLD,
    )

    const runIds = stuckSubmissions
      .map((record) => record.agenticRunId)
      .filter((runId): runId is string => runId !== null)
    // A staff report, so this is read-only history: agenticRunId may name
    // an archived run or a native compliance run. It is not a live gate. The
    // store matters to the page: only a native ID has a detail page to open.
    const runStoreById = await findComplianceRunStores(this.client, runIds)
    const stuckSubmissionsWithRun = stuckSubmissions.map((record) => {
      const held = record.agenticRunId
        ? runStoreById.get(record.agenticRunId)
        : undefined
      return {
        record,
        runStatus: record.agenticRunId ? (held?.status ?? 'unknown') : null,
        runInNativeStore: held?.native ?? false,
      }
    })

    const awaitingPinCutoff = subDays(now, awaitingPinFloorDays)
    const nudgeCutoff = subDays(now, AWAITING_PIN_NUDGE_DAYS)
    // When the PIN went out: the detection sweep's stamp, else when CV reached
    // APPROVED (Peerly issues the PIN on that transition). Never `updatedAt` —
    // any write to the row bumps it, so an unrelated update would reset a
    // three-week-old wait to "PIN out 0d".
    const pinSentAt = (record: RecordWithCampaign) =>
      record.pinSentDetectedAt ?? record.peerlyCvStatusChangedAt
    // How long the candidate has been waiting with no PIN at all. Measured
    // from the CV submission, not the last status change: REQUESTED ->
    // IN_REVIEW is a transition, not a delivery, and this section exists to
    // surface the total wait. Keying it off any *ChangedAt column would
    // restart the clock every time CampaignVerify moved the record sideways.
    const cvWaitingSince = (record: RecordWithCampaign) =>
      record.peerlySubmissionStartedAt ?? record.createdAt

    // A record carrying neither timestamp gives us no basis for "PIN out Nd".
    // Falling back to createdAt would report the campaign's own age, so a
    // months-old campaign reads as months of PIN delay that never happened —
    // the same class of wrong number the updatedAt clock produced. Drop it
    // from the nudge rather than print an age we can't stand behind.
    const agingAwaitingPin = agingCvInFlight.flatMap((record) => {
      const sentAt = pinSentAt(record)
      return record.peerlyCvStatus === PeerlyCvVerificationStatus.APPROVED &&
        sentAt !== null &&
        isBefore(sentAt, awaitingPinCutoff)
        ? [{ record, sentAt }]
        : []
    })
    const agingCvUnissued = agingCvInFlight
      .filter(
        (record) =>
          record.peerlyCvStatus !== PeerlyCvVerificationStatus.APPROVED &&
          isBefore(cvWaitingSince(record), nudgeCutoff),
      )
      .map((record) => ({ record, waitingSince: cvWaitingSince(record) }))

    // A record whose user is missing can't be evaluated (or dispatched) — it
    // stays listed rather than silently vanishing. Publishable-but-unclaimed
    // records are excluded: those are the sweep's to dispatch within its next
    // cycle, not a candidate-side stall.
    const deferredDispatch = deferredDispatchCandidates.filter(
      (record) =>
        !record.campaign.user ||
        !wouldBePublishableAfterFallbacks(
          record.campaign.website?.content,
          record.campaign.user,
          record.campaign,
        ),
    )

    return {
      stuckSubmissions: stuckSubmissionsWithRun,
      errorRecords,
      rejectedRecords,
      billingBlocked,
      stuckDomains,
      heldDomains,
      inReviewToEscalate,
      waitingToFinalizeToEscalate,
      agingAwaitingPin,
      agingCvUnissued,
      deferredDispatch,
      neverReachedCv,
      profileStalled,
    }
  }

  // Backs GET /campaigns/tcr-compliance/admin/status-snapshot (the gp-admin
  // 10DLC status page). Same collection pass as the nightly report, mapped to
  // the cross-service contract; every bucket is present (possibly empty), in
  // taxonomy order. The internal-alert cases (CV never reached / profile
  // stalled, ENG-10966) stay off the page — they are one-time engineering
  // pings, not a triage queue.
  async getAdminStatusSnapshot(): Promise<TenDlcStatusSnapshot> {
    const now = new Date()
    // Floor 0: the page lists every issued PIN so staff can resend on the
    // first "my PIN never arrived" report, not after the report's 7d nudge.
    const snapshot = await this.collectStatusSnapshot(now, {
      awaitingPinFloorDays: 0,
    })
    const assignedPas = await this.assignedPasByCampaign([
      ...[
        ...snapshot.stuckSubmissions.map(({ record }) => record),
        ...snapshot.errorRecords,
        ...snapshot.rejectedRecords,
        ...snapshot.billingBlocked,
        ...snapshot.inReviewToEscalate,
        ...snapshot.waitingToFinalizeToEscalate,
        ...snapshot.deferredDispatch,
        ...snapshot.agingAwaitingPin.map(({ record }) => record),
        ...snapshot.agingCvUnissued.map(({ record }) => record),
      ].map((record) => record.campaign),
      ...[...snapshot.stuckDomains, ...snapshot.heldDomains].map(
        (domain) => domain.website.campaign,
      ),
    ])
    const keys = TenDlcStatusBucketKeySchema.enum
    const entry = (
      record: RecordWithCampaign,
      since: Date | null,
      extra: Partial<TenDlcStatusEntry> = {},
    ): TenDlcStatusEntry => ({
      campaignId: record.campaignId,
      campaignSlug: record.campaign.slug,
      userId: record.campaign.userId,
      committeeName: record.committeeName,
      assignedPa: assignedPas.get(record.campaignId) ?? null,
      peerlyIdentityId: record.peerlyIdentityId,
      filingUrl: record.filingUrl,
      since: since?.toISOString() ?? null,
      agenticRunId: null,
      runStatus: null,
      runInNativeStore: false,
      domainName: null,
      domainStatus: null,
      escalatedAt: null,
      peerlyCvStatus: record.peerlyCvStatus,
      cvValidationFailedAt: record.cvValidationFailedAt?.toISOString() ?? null,
      missingUser: false,
      ...extra,
    })
    const domainEntry = (domain: DomainWithCampaign): TenDlcStatusEntry => ({
      campaignId: domain.website.campaignId,
      campaignSlug: domain.website.campaign.slug,
      userId: domain.website.campaign.userId,
      committeeName: null,
      assignedPa: assignedPas.get(domain.website.campaignId) ?? null,
      peerlyIdentityId: null,
      filingUrl: null,
      since: domain.createdAt.toISOString(),
      agenticRunId: null,
      runStatus: null,
      runInNativeStore: false,
      domainName: domain.name,
      domainStatus: domain.status,
      escalatedAt: null,
      peerlyCvStatus: null,
      cvValidationFailedAt: null,
      missingUser: false,
    })
    return {
      generatedAt: now.toISOString(),
      buckets: [
        {
          key: keys.stuckSubmission,
          entries: snapshot.stuckSubmissions.map(
            ({ record, runStatus, runInNativeStore }) =>
              entry(record, record.kickoffSentAt ?? record.createdAt, {
                agenticRunId: record.agenticRunId,
                runStatus,
                runInNativeStore,
              }),
          ),
        },
        {
          key: keys.kickoffError,
          entries: snapshot.errorRecords.map((record) =>
            entry(record, record.updatedAt),
          ),
        },
        {
          key: keys.rejected,
          entries: snapshot.rejectedRecords.map((record) =>
            entry(record, record.updatedAt),
          ),
        },
        {
          key: keys.billingBlocked,
          entries: snapshot.billingBlocked.map((record) =>
            entry(record, record.peerlyBillingBlockedAt),
          ),
        },
        {
          key: keys.domainPurchaseIncomplete,
          entries: snapshot.stuckDomains.map(domainEntry),
        },
        {
          key: keys.domainNotResolving,
          entries: snapshot.heldDomains.map(domainEntry),
        },
        {
          key: keys.cvInReviewStalled,
          entries: snapshot.inReviewToEscalate.map((record) =>
            entry(record, record.peerlyCvStatusChangedAt, {
              escalatedAt: record.cvInReviewEscalatedAt?.toISOString() ?? null,
            }),
          ),
        },
        {
          key: keys.finalizeStalled,
          entries: snapshot.waitingToFinalizeToEscalate.map((record) =>
            entry(record, record.peerlyProfileStatusChangedAt, {
              escalatedAt:
                record.finalizeStalledEscalatedAt?.toISOString() ?? null,
            }),
          ),
        },
        {
          key: keys.dispatchDeferred,
          entries: snapshot.deferredDispatch.map((record) =>
            entry(record, record.createdAt, {
              missingUser: !record.campaign.user,
            }),
          ),
        },
        {
          key: keys.awaitingPin,
          entries: snapshot.agingAwaitingPin.map(({ record, sentAt }) =>
            entry(record, sentAt),
          ),
        },
        {
          key: keys.cvUnissued,
          entries: snapshot.agingCvUnissued.map(({ record, waitingSince }) =>
            entry(record, waitingSince),
          ),
        },
      ],
    }
  }

  // The campaign's assigned success person is its HubSpot company owner,
  // read live and best-effort, one read per company (the SMS console's
  // queue batches the same lookup). getCrmCompanyOwnerName never rejects
  // — every HubSpot failure inside it logs, alerts, and resolves '' — so
  // an empty name is the only unassigned signal to normalize.
  // Admin-snapshot only: the nightly Slack report never pays this CRM cost.
  private async assignedPasByCampaign(
    campaigns: Campaign[],
  ): Promise<Map<number, string | null>> {
    const hubspotIdByCampaign = new Map<number, string | undefined>(
      campaigns.map((campaign) => [campaign.id, campaign.data?.hubspotId]),
    )
    const nameByHubspotId = new Map<string, Promise<string | null>>()
    const ownerName = (hubspotId: string) => {
      const pending =
        nameByHubspotId.get(hubspotId) ??
        this.crmCampaigns
          .getCrmCompanyOwnerName(hubspotId)
          .then((name) => name.trim() || null)
      nameByHubspotId.set(hubspotId, pending)
      return pending
    }
    const byCampaign = new Map<number, string | null>()
    await Promise.all(
      [...hubspotIdByCampaign].map(async ([campaignId, hubspotId]) => {
        byCampaign.set(
          campaignId,
          hubspotId ? await ownerName(hubspotId) : null,
        )
      }),
    )
    return byCampaign
  }

  // Returns false when the Slack post fails; runNightlyReport throws on it,
  // so a missed report retries instead of silently skipping the night.
  async handleNightlyReport({
    reportDate,
  }: {
    reportDate: string
  }): Promise<boolean> {
    const now = new Date()
    const proOnly = { campaign: reportableCampaign }
    const {
      stuckSubmissions,
      errorRecords,
      rejectedRecords,
      billingBlocked,
      stuckDomains,
      heldDomains,
      inReviewToEscalate,
      waitingToFinalizeToEscalate,
      agingAwaitingPin,
      agingCvUnissued,
      deferredDispatch,
      neverReachedCv,
      profileStalled,
    } = await this.collectStatusSnapshot(now)

    const failureSections: ReportSection[] = [
      {
        title: '🛑 Submission never completed (>24h after kickoff)',
        lines: stuckSubmissions.map(({ record, runStatus }) => {
          const kickedOffAt = record.kickoffSentAt ?? record.createdAt
          return (
            `${campaignRef(record)} — kicked off ` +
            `${differenceInCalendarDays(now, kickedOffAt)}d ago, run ` +
            (record.agenticRunId
              ? `\`${record.agenticRunId}\` (${runStatus})`
              : 'none')
          )
        }),
      },
      {
        title: '🛑 Kickoff rejected (status `error`)',
        lines: errorRecords.map(
          (record) =>
            `${campaignRef(record)} — errored ` +
            `${differenceInCalendarDays(now, record.updatedAt)}d ago`,
        ),
      },
      {
        title: '🛑 Rejected by Peerly/CampaignVerify',
        lines: rejectedRecords.map(
          (record) =>
            `${campaignRef(record)} — rejected ` +
            `${differenceInCalendarDays(now, record.updatedAt)}d ago, ` +
            'needs a data repair',
        ),
      },
      {
        title: '🛑 Peerly billing block active',
        lines: billingBlocked.map(
          (record) =>
            `${campaignRef(record)} — blocked at ` +
            (record.peerlyBillingBlockedAt
              ? formatDate(record.peerlyBillingBlockedAt, DateFormats.usDate)
              : 'unknown'),
        ),
      },
      {
        title: '🛑 Domain purchase never completed',
        lines: stuckDomains.map(
          (domain) =>
            `• ${domain.website.campaign.slug} (campaign ` +
            `${domain.website.campaignId}) — domain ${domain.name} bought ` +
            `${differenceInCalendarDays(now, domain.createdAt)}d ago, never ` +
            'registrant-verified',
        ),
      },
      {
        title: '🛑 Domain not resolving (registry hold?)',
        lines: heldDomains.map(
          (domain) =>
            `• ${domain.website.campaign.slug} (campaign ` +
            `${domain.website.campaignId}) — ${domain.name} has no DNS ` +
            `delegation despite domain status \`${domain.status}\` — run ` +
            '`whois` to check for serverHold; if held, file at ' +
            'https://abuse.radix.website/unsuspension',
        ),
      },
      {
        title: '⚠️ Escalated to Peerly: CV IN_REVIEW >3 business days',
        lines: inReviewToEscalate.map(
          (record) =>
            `${campaignRef(record)} — identity ${record.peerlyIdentityId}, ` +
            `IN_REVIEW ${differenceInBusinessDays(now, record.peerlyCvStatusChangedAt)}` +
            ` business days (${
              record.cvInReviewEscalatedAt
                ? `escalated ${formatDate(record.cvInReviewEscalatedAt, DateFormats.usDate)}`
                : 'escalation pending'
            })`,
        ),
      },
      {
        title: '⚠️ Escalated to Peerly: waiting_to_finalize >3 business days',
        lines: waitingToFinalizeToEscalate.map(
          (record) =>
            `${campaignRef(record)} — identity ${record.peerlyIdentityId}, ` +
            `waiting_to_finalize ${differenceInBusinessDays(now, record.peerlyProfileStatusChangedAt)}` +
            ` business days (${
              record.finalizeStalledEscalatedAt
                ? `escalated ${formatDate(record.finalizeStalledEscalatedAt, DateFormats.usDate)}`
                : 'escalation pending'
            })`,
        ),
      },
    ]

    const nudgeSection: ReportSection = {
      title: `⏳ Awaiting PIN >${AWAITING_PIN_NUDGE_DAYS}d (candidate nudge)`,
      lines: agingAwaitingPin.map(
        ({ record, sentAt }) =>
          `${campaignRef(record)} — identity ${record.peerlyIdentityId}, ` +
          `PIN out ${differenceInCalendarDays(now, sentAt)}d`,
      ),
    }

    // Deliberately not a nudge: no PIN exists, so contacting the candidate can
    // only push them into a PIN box they cannot satisfy. Waiting on
    // CampaignVerify; IN_REVIEW past the business-day floor escalates to
    // Peerly through its own section.
    const cvUnissuedSection: ReportSection = {
      title:
        `⏳ CampaignVerify still reviewing >${AWAITING_PIN_NUDGE_DAYS}d ` +
        '(no PIN issued — do not nudge)',
      lines: agingCvUnissued.map(
        ({ record, waitingSince }) =>
          `${campaignRef(record)} — identity ${record.peerlyIdentityId}, ` +
          `no PIN issued, waiting ` +
          `${differenceInCalendarDays(now, waitingSince)}d ` +
          `(CV ${record.peerlyCvStatus})`,
      ),
    }

    // Nudge-style, not counted as stuck: after the dispatch gate shipped this
    // is a candidate-action item (author bio/issues), and the sweep dispatches
    // automatically the moment they do.
    const deferredDispatchSection: ReportSection = {
      title:
        '⏳ Dispatch deferred: candidate profile incomplete (candidate nudge)',
      lines: deferredDispatch.map(
        (record) =>
          `${campaignRef(record)} — submitted ` +
          `${differenceInCalendarDays(now, record.createdAt)}d ago, ` +
          // A missing user is a data-integrity problem, not a candidate
          // action item — label it so staff repair the record instead of
          // chasing the candidate for content.
          (record.campaign.user
            ? 'waiting on a genuine bio/policy issue'
            : 'missing user association (data repair needed)'),
      ),
    }

    const stuckCount = failureSections.reduce(
      (sum, section) => sum + section.lines.length,
      0,
    )
    const populated = [
      ...failureSections,
      deferredDispatchSection,
      nudgeSection,
      cvUnissuedSection,
    ].filter((section) => section.lines.length > 0)

    const blocks: SlackMessageBlock[] = [
      {
        type: SlackMessageType.HEADER,
        text: {
          type: SlackMessageType.PLAIN_TEXT,
          text:
            stuckCount > 0
              ? `🚨 10DLC nightly report — ${reportDate}: ${stuckCount} stuck`
              : `✅ 10DLC nightly report — ${reportDate}: no campaigns stuck`,
        },
      },
      ...populated.map(sectionToBlock),
    ]

    if (stuckCount === 0) {
      const [submitted, pending, approved] = await Promise.all([
        this.model.count({
          where: { ...proOnly, status: TcrComplianceStatus.submitted },
        }),
        this.model.count({
          where: { ...proOnly, status: TcrComplianceStatus.pending },
        }),
        this.model.count({
          where: { ...proOnly, status: TcrComplianceStatus.approved },
        }),
      ])
      blocks.push(
        mrkdwnSection(
          `In flight (Pro): ${submitted} submitted · ${pending} pending ` +
            `carrier review · ${approved} approved`,
        ),
      )
    }

    const posted = await this.slack.message(
      { blocks },
      SlackChannel.bot10DlcCompliance,
    )
    if (posted === undefined) {
      this.logger.error(
        { reportDate, stuckCount },
        '[10DLC nightly report] Slack post failed; job will retry',
      )
      return false
    }

    // Cases 1 and 3a (ENG-10966): our own engineering bugs, so they ping the
    // internal channel once instead of relisting in this report every night.
    // The vendor escalations (cases 2/3b) do NOT run here — the weekday 11am
    // ET job owns them, so a record detected tonight renders "escalation
    // pending" in the mirror sections until that job next fires.
    await this.alertCvNeverReached(neverReachedCv, now)
    await this.alertProfileStalled(profileStalled, now)

    this.logger.info(
      {
        reportDate,
        stuckCount,
        awaitingPin: agingAwaitingPin.length,
        cvUnissued: agingCvUnissued.length,
        deferredDispatch: deferredDispatch.length,
      },
      '[10DLC nightly report] Posted',
    )
    return true
  }

  // NS lookup, not A: a registry hold removes the delegation itself, and an
  // apex A read can be answered from a resolver cache long after the hold
  // lands. Batched so a large fleet doesn't fan every query out against the
  // VPC resolver at once.
  private async sweepDomainsWithoutDelegation(
    domains: DomainWithCampaign[],
  ): Promise<DomainWithCampaign[]> {
    const resolver = new Resolver({
      timeout: DNS_LOOKUP_TIMEOUT_MS,
      tries: 1,
    })
    const held: DomainWithCampaign[] = []
    for (let i = 0; i < domains.length; i += DNS_SWEEP_BATCH_SIZE) {
      const batch = domains.slice(i, i + DNS_SWEEP_BATCH_SIZE)
      const results = await Promise.all(
        batch.map(async (domain) => {
          try {
            await resolver.resolveNs(domain.name)
            return null
          } catch (err) {
            const code = err instanceof Error && 'code' in err ? err.code : null
            if (typeof code === 'string' && DNS_NO_DELEGATION_CODES.has(code)) {
              return domain
            }
            this.logger.warn(
              { err, domain: domain.name },
              '[10DLC nightly report] Inconclusive DNS lookup; domain ' +
                'skipped this night',
            )
            return null
          }
        }),
      )
      held.push(
        ...results.filter(
          (domain): domain is DomainWithCampaign => domain !== null,
        ),
      )
    }
    return held
  }

  // Once-only claim on cvNeverReachedAlertedAt before pinging the internal
  // engineering channel (case 1, ENG-10966) — an identity minted but the CV
  // never showed a status is our submit pipeline dropping the request, not a
  // vendor stall or a candidate wait, so it needs a person to look once
  // rather than reappear in every nightly report. Never cleared: a null CV
  // status can't recur on a fixed row (see the schema comment).
  private async alertCvNeverReached(records: RecordWithCampaign[], now: Date) {
    for (const record of records) {
      const claimedAt = new Date()
      const claim = await this.model.updateMany({
        where: { id: record.id, cvNeverReachedAlertedAt: null },
        data: { cvNeverReachedAlertedAt: claimedAt },
      })
      if (claim.count === 0) {
        continue
      }

      const submittedAt = record.peerlySubmissionStartedAt ?? record.createdAt
      const posted = await this.slack.message(
        {
          blocks: [
            mrkdwnSection(
              internalStallAlertMessage({
                record,
                caseLabel: 'CV never reached',
                detail:
                  `Submitted ${differenceInCalendarDays(now, submittedAt)}d ` +
                  'ago; CampaignVerify has never shown a status — the ' +
                  'submission likely never reached Peerly.',
              }),
            ),
          ],
        },
        SlackChannel.bot10DlcCompliance,
      )
      if (posted !== undefined) {
        continue
      }

      // If this rollback itself fails, the claim stays set forever with no
      // alert ever sent — log loudly so it's visible rather than silently
      // stranding the record unalerted.
      try {
        await this.model.updateMany({
          where: { id: record.id, cvNeverReachedAlertedAt: claimedAt },
          data: { cvNeverReachedAlertedAt: null },
        })
        this.logger.error(
          { tcrComplianceId: record.id },
          '[10DLC nightly report] CV-never-reached alert post failed; ' +
            'claim rolled back for retry',
        )
      } catch (err) {
        this.logger.error(
          { err, tcrComplianceId: record.id },
          '[10DLC nightly report] CV-never-reached alert post failed and ' +
            'the claim rollback also failed; record is stuck unalerted ' +
            'until repaired',
        )
      }
    }
  }

  // Same once-only claim/rollback pattern as alertCvNeverReached, on
  // profileStalledAlertedAt (case 3a, ENG-10966). Unlike that column, this
  // one IS cleared on progress — see pollProfileStatus in
  // cvStatusPoll.service.ts — because a brand can genuinely re-enter
  // `pending` from `finalized`, so a fixed row must be able to re-alert.
  private async alertProfileStalled(records: RecordWithCampaign[], now: Date) {
    for (const record of records) {
      const claimedAt = new Date()
      const claim = await this.model.updateMany({
        where: { id: record.id, profileStalledAlertedAt: null },
        data: { profileStalledAlertedAt: claimedAt },
      })
      if (claim.count === 0) {
        continue
      }

      const changedAt = record.peerlyProfileStatusChangedAt ?? record.updatedAt
      const posted = await this.slack.message(
        {
          blocks: [
            mrkdwnSection(
              internalStallAlertMessage({
                record,
                caseLabel: 'PIN verified, profile stalled',
                detail:
                  `Profile pending ${differenceInCalendarDays(now, changedAt)}d; ` +
                  'the PIN was verified but we never minted/attached the ' +
                  'CV token or never called /approve.',
              }),
            ),
          ],
        },
        SlackChannel.bot10DlcCompliance,
      )
      if (posted !== undefined) {
        continue
      }

      try {
        await this.model.updateMany({
          where: { id: record.id, profileStalledAlertedAt: claimedAt },
          data: { profileStalledAlertedAt: null },
        })
        this.logger.error(
          { tcrComplianceId: record.id },
          '[10DLC nightly report] Profile-stalled alert post failed; ' +
            'claim rolled back for retry',
        )
      } catch (err) {
        this.logger.error(
          { err, tcrComplianceId: record.id },
          '[10DLC nightly report] Profile-stalled alert post failed and ' +
            'the claim rollback also failed; record is stuck unalerted ' +
            'until repaired',
        )
      }
    }
  }

  // Once-only claim on cvInReviewEscalatedAt before posting to the shared
  // vendor channel (ENG-10796 case 2), mirroring the pinSentDetectedAt
  // claim/rollback pattern. A failed post rolls the claim back (scoped to
  // the exact timestamp written) so the next nightly run retries.
  private async escalateInReviewStalls(
    records: (RecordWithCampaign & { peerlyCvStatusChangedAt: Date })[],
    now: Date,
  ) {
    for (const record of records) {
      const claimedAt = new Date()
      const claim = await this.model.updateMany({
        where: { id: record.id, cvInReviewEscalatedAt: null },
        data: { cvInReviewEscalatedAt: claimedAt },
      })
      if (claim.count === 0) {
        continue
      }

      const posted = await this.slack.message(
        {
          blocks: [
            mrkdwnSection(
              vendorEscalationMessage({
                record,
                stateLabel: 'Campaign Verify has been `IN_REVIEW`',
                since: record.peerlyCvStatusChangedAt,
                now,
                ask:
                  'Could you confirm Campaign Verify is able to reach the ' +
                  'election authority for this filing, or share a status ' +
                  'update?',
              }),
            ),
          ],
        },
        SlackChannel.sharedGoodpartyPeerly10Dlc,
      )
      if (posted !== undefined) {
        continue
      }

      // If this rollback itself fails, the claim stays set forever with no
      // post ever sent — log loudly so it's visible rather than silently
      // stranding the record outside every future night's claim attempt.
      try {
        await this.model.updateMany({
          where: { id: record.id, cvInReviewEscalatedAt: claimedAt },
          data: { cvInReviewEscalatedAt: null },
        })
        this.logger.error(
          { tcrComplianceId: record.id },
          '[10DLC nightly report] Vendor escalation post failed ' +
            '(CV IN_REVIEW); claim rolled back for retry',
        )
      } catch (err) {
        this.logger.error(
          { err, tcrComplianceId: record.id },
          '[10DLC nightly report] Vendor escalation post failed and the ' +
            'claim rollback also failed (CV IN_REVIEW); record is stuck ' +
            'unescalated until repaired',
        )
      }
    }
  }

  // Same once-only claim/rollback pattern as escalateInReviewStalls, on
  // finalizeStalledEscalatedAt (ENG-10796 case 3b).
  private async escalateWaitingToFinalizeStalls(
    records: (RecordWithCampaign & {
      peerlyProfileStatusChangedAt: Date
    })[],
    now: Date,
  ) {
    for (const record of records) {
      const claimedAt = new Date()
      const claim = await this.model.updateMany({
        where: { id: record.id, finalizeStalledEscalatedAt: null },
        data: { finalizeStalledEscalatedAt: claimedAt },
      })
      if (claim.count === 0) {
        continue
      }

      const posted = await this.slack.message(
        {
          blocks: [
            mrkdwnSection(
              vendorEscalationMessage({
                record,
                stateLabel: 'The brand profile has been `waiting_to_finalize`',
                since: record.peerlyProfileStatusChangedAt,
                now,
                ask:
                  'Could you confirm the finalize step so this brand can ' +
                  'reach MNO review?',
              }),
            ),
          ],
        },
        SlackChannel.sharedGoodpartyPeerly10Dlc,
      )
      if (posted !== undefined) {
        continue
      }

      // See escalateInReviewStalls — guard the rollback itself so a DB
      // failure here doesn't silently strand the record unescalated forever.
      try {
        await this.model.updateMany({
          where: { id: record.id, finalizeStalledEscalatedAt: claimedAt },
          data: { finalizeStalledEscalatedAt: null },
        })
        this.logger.error(
          { tcrComplianceId: record.id },
          '[10DLC nightly report] Vendor escalation post failed ' +
            '(waiting_to_finalize); claim rolled back for retry',
        )
      } catch (err) {
        this.logger.error(
          { err, tcrComplianceId: record.id },
          '[10DLC nightly report] Vendor escalation post failed and the ' +
            'claim rollback also failed (waiting_to_finalize); record is ' +
            'stuck unescalated until repaired',
        )
      }
    }
  }
}
