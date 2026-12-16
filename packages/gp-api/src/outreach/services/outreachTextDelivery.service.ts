import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { format, isValid, max, parseISO } from 'date-fns'
import parseCsv from 'neat-csv'
import { MAX_RESOLVED_ID_SET_SIZE } from '@/contactInteraction/resolvedIdSetCap.const'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import {
  ContactsFilterResolutionInput,
  ContactsService,
} from '@/contacts/services/contacts.service'
import type { PersonOutput } from '@/contacts/schemas/person.schema'
import { resolveFilterAudience } from '@/contacts/utils/audienceResolution.util'
import {
  Organization,
  OutreachHandoffApiStep,
  OutreachHandoffHandler,
  OutreachHandoffStatus,
  OutreachStatus,
  Prisma,
  User,
} from '@/generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { csvEscape } from '@/shared/util/csv.util'
import { IS_NON_PROD_DEPLOY } from '@/shared/util/appEnvironment.util'
import { SERVE_TEXT_SEND_API_FLAG } from '@/shared/util/servePanelWaveAgentFlag.util'
import { resolveSendWindowTimeZone } from '@/shared/util/sendWindowTimeZone.util'
import {
  FIXTURE_USER_EMAIL_PATTERN,
  isInternalUser,
} from '@/users/util/users.util'
import {
  normalizePhoneNumber,
  phoneDigitsKey,
} from '@/shared/util/strings.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { VoterFileFilterService } from '@/voters/services/voterFileFilter.service'
import {
  resolveBucket,
  resolveSendKeyPrefix,
} from '../util/outreachTextCsvLocation.util'
import {
  TEXT_DELIVERY_HANDOFF_PORT,
  TextDeliveryHandoffPort,
} from '../interfaces/textDeliveryHandoff.interface'
import { agentSendTimeOn } from './outreachServeSmsCreate.service'
import {
  fundedTextSendWhere,
  OutreachTextSendFundingService,
  type TextSendUnfundedReason,
} from './outreachTextSendFunding.service'

/**
 * The shared delivery layer's outbound half. Knows nothing about polls or
 * SMS: it resolves an audience, scrubs opt-outs, dedupes by phone, captures
 * the phone-to-person map, and hands the send to fulfilment.
 *
 * The test for whether something belongs here: would it still be true if we
 * swapped Slack for a real vendor? Scrubbing opt-outs, yes. Ranking themes,
 * no — that is the polls layer.
 *
 * See docs/features/serve-sms.md, "Layer 1: Delivery".
 */

/**
 * Who to reach. The product resolves its own audience; delivery owns what
 * happens to it.
 *
 * The sample branch is what a self-serve poll passes when it asks for a random
 * sample of the district instead of a saved list.
 */
export type TextDeliveryAudience =
  | { kind: 'savedFilter'; voterFileFilterId: number }
  | { kind: 'sample'; size: number; excludePersonIds?: string[] }

export type AgentHandoffPlan = {
  /** Missing reads as 'agent'. */
  handler?: 'agent' | 'api'
  mode: 'shadow' | 'auto'
  sendAt: Date
  timeZone: string
}

export interface RequestSendInput {
  /** The envelope. Org-scoped; a Serve row carries no campaignId. */
  outreachId: number
  audience: TextDeliveryAudience
  /** Sent verbatim. Delivery never edits the message. */
  message: string
  imageUrl?: string
  /** Local calendar day, "YYYY-MM-DD". Serve sends at a fixed 11am local. */
  scheduledLocalDate: string
  /** 1, then incremented per expansion. Keys the CSV so retries reuse it. */
  sendSeq: number
  /**
   * The number of texts this send was actually paid for. The audience is
   * re-resolved live at send time, days after checkout, so the saved list
   * can have GROWN — an edit, or people-db drift. Without a ceiling the
   * send would text more constituents than were purchased and bill nobody
   * for the difference. Undefined only for a legacy row with no recorded
   * count, which is not capped rather than capped to zero.
   */
  paidRecipientCap?: number
  /**
   * Set by a caller whose send a swarm agent will schedule in the vendor
   * console. Delivery records the hand-off row the agent polls and says so in
   * the Slack post; it never learns why the caller chose the agent.
   */
  agentHandoff?: AgentHandoffPlan
  /**
   * The job's abort signal. Checked while the audience resolves and before
   * anything is handed off, so a send cut short by a deploy hands its claim
   * back and its retry sends, instead of being killed mid-way and stranding
   * the row `in_progress`.
   */
  signal?: AbortSignal
}

export interface RequestSendResult {
  /**
   * Whether this call resolved the audience, which is what makes the two
   * `excluded*` counts mean anything. False when the CSV a previous attempt
   * wrote was reused, and false when the spine refused the send — neither
   * resolves anything, so both counts are 0 meaning "not measured" rather
   * than "none". Without this a caller cannot tell the two apart.
   */
  audienceResolved: boolean
  recipientCount: number
  /**
   * How many people THIS audience lost to the opt-out scrub: they matched
   * the filter, had a cell phone, and were dropped for having opted out.
   *
   * Not the size of the org's opt-out list. An org with 1,000 historical
   * opt-outs whose filter reaches 5 of them reports 5.
   */
  excludedOptedOutCount: number
  excludedDuplicateCount: number
  /** The deterministic S3 key this send's recipient CSV was written under. */
  sendKey: string
  /**
   * Set only when nothing was handed off and never will be, so the caller
   * completes rather than retrying. `not_sendable` is the spine refusing the
   * claim — canceled, unpaid, or already sent — and leaves the row where it
   * was. `send_failed` is a send that cannot be made at all (see the 4xx
   * rule in `requestSend`) and leaves the row `failed`. `unfunded` is a
   * pending send with neither a paid checkout nor a live managed civic panel
   * wave behind it; the row is left where it was and the alarm is raised.
   */
  terminalReason?: 'not_sendable' | 'send_failed' | 'unfunded'
}

/**
 * The shape fulfilment already receives from polls (`buildCsvFromContacts`
 * in queueConsumer.service.ts). Kept byte-identical so the human on the other
 * end of the handoff does not learn a second format when polls moves onto
 * this layer.
 */
const CSV_COLUMNS = ['id', 'firstName', 'lastName', 'cellPhone'] as const

/**
 * Widened to `number` on purpose: `HttpException.getStatus()` returns a plain
 * number, and comparing it against the enum member trips
 * `no-unsafe-enum-comparison`.
 */
const SERVER_ERROR_FLOOR: number = HttpStatus.INTERNAL_SERVER_ERROR

/**
 * The only spine status a send may start from: what the purchase handler's
 * `pending_payment → pending` CAS leaves behind. Anything else means the row
 * was canceled, is already sending, or was never paid for, and none of those
 * may reach fulfilment.
 *
 * An expansion (`sendSeq > 1`) is a follow-on to a send that already moved
 * the spine, so it claims its own `OutreachPollExpansion` row, the same
 * `pending → in_progress`, and never writes the spine.
 */
const SENDABLE_STATUS = OutreachStatus.pending

const FIRST_SEND_SEQ = 1

type ResolvedRecipient = {
  personId: string
  firstName: string | null
  lastName: string | null
  cellPhone: string
}

// Numbers this send must not text, as phoneDigitsKey keys. `optedOut` is
// every number that replied STOP to the org. `invited` is every number an
// earlier civic panel invite texted, filled only for a send that invites:
// the invite criteria exclude people, and a second voter record on the same
// number would otherwise be invited again.
type PhoneScrub = {
  optedOut: Set<string>
  invited: Set<string>
}

const toPhoneKeys = (phones: string[]): Set<string> =>
  new Set(phones.flatMap((phone) => phoneDigitsKey(phone) ?? []))

type ResolvedAudience = {
  recipients: ResolvedRecipient[]
  excludedDuplicateCount: number
  excludedOptedOutCount: number
}

const toRecipient = (
  person: PersonOutput & { cellPhone: string },
): ResolvedRecipient => ({
  personId: person.id,
  firstName: person.firstName ?? null,
  lastName: person.lastName ?? null,
  cellPhone: person.cellPhone,
})

const buildRecipientCsv = (recipients: ResolvedRecipient[]): string => {
  const lines = [CSV_COLUMNS.join(',')]
  for (const recipient of recipients) {
    lines.push(
      [
        recipient.personId,
        recipient.firstName,
        recipient.lastName,
        recipient.cellPhone,
      ]
        .map(csvEscape)
        .join(','),
    )
  }
  return lines.join('\n')
}

/**
 * A calendar day rendered for a human, with no timezone arithmetic: `parseISO`
 * on a date-only string produces local midnight, so formatting it can never
 * shift the day the way a UTC instant would. The send TIME is a product
 * constant (Serve sends at 11am local) and is deliberately not stated here —
 * the delivery layer does not know which product it is carrying.
 */
const formatScheduledDate = (scheduledLocalDate: string): string => {
  const parsed = parseISO(scheduledLocalDate)
  return isValid(parsed) ? format(parsed, 'PP') : scheduledLocalDate
}

// Based on OutreachTextRecipient: the phone-to-person map is the only table
// this service owns outright, and `this.client` reaches the spine and the
// organization it also has to read.
@Injectable()
export class OutreachTextDeliveryService extends createPrismaBase(
  MODELS.OutreachTextRecipient,
) {
  constructor(
    private readonly contactsService: ContactsService,
    private readonly voterFileFilterService: VoterFileFilterService,
    private readonly contactInteractionTextService: ContactInteractionTextService,
    private readonly s3Service: S3Service,
    @Inject(TEXT_DELIVERY_HANDOFF_PORT)
    private readonly handoffPort: TextDeliveryHandoffPort,
    private readonly funding: OutreachTextSendFundingService,
    private readonly features: FeaturesService,
    private readonly organizations: OrganizationsService,
  ) {
    super()
  }

  /**
   * A send that arrives with no plan goes to the Scale to Win API handler
   * when the organization's owner has `serve-text-send-api` on. Staff owners
   * stay manual, and anything but the `on` variant (including an unconfigured
   * or unreachable Amplitude) is no plan.
   *
   * An api row an earlier attempt already committed wins over the live flag:
   * that attempt's Slack post can still have failed, and the retry must post
   * the note the row's own handler calls for, not read the flag again.
   */
  private async resolveServeApiPlan(
    official: User,
    organization: Organization,
    outreachId: number,
    sendSeq: number,
    scheduledLocalDate: string,
  ): Promise<AgentHandoffPlan | undefined> {
    const existing = await this.client.outreachTextHandoff.findFirst({
      where: { outreachId, sendSeq, handler: OutreachHandoffHandler.api },
      select: { mode: true, timeZone: true, sendAt: true },
    })
    if (existing) {
      return {
        handler: 'api',
        mode: existing.mode === 'auto' ? 'auto' : 'shadow',
        timeZone: existing.timeZone,
        sendAt: existing.sendAt,
      }
    }
    // Temporary, for the ENG-11912 dev end-to-end: /validate-feature fixture
    // users are @goodparty.org, so the staff bypass would keep them off the
    // flag. Removed by the follow-up PR.
    const isFixtureOnNonProd =
      IS_NON_PROD_DEPLOY && FIXTURE_USER_EMAIL_PATTERN.test(official.email)
    if (!isFixtureOnNonProd && isInternalUser({ email: official.email })) {
      return undefined
    }
    const variant = await this.features.getFeatureVariant({
      user: official,
      feature: SERVE_TEXT_SEND_API_FLAG,
    })
    if (variant !== 'on') {
      return undefined
    }
    // A stale position or district id 404s. That is no reason to fail a paid
    // send; it falls back to the default zone like an org with no district.
    let state: string | undefined
    try {
      state = (
        await this.organizations.getDistrictForOrgSlug(organization.slug)
      )?.state
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        throw error
      }
    }
    const timeZone = resolveSendWindowTimeZone(state)
    // A poll expansion carries its outreach's original date, usually days old,
    // and a poll can be approved after its date. A sendAt more than the
    // overdue window in the past would be flagged on the next sweep.
    return {
      handler: 'api',
      mode: 'shadow',
      timeZone,
      sendAt: max([agentSendTimeOn(scheduledLocalDate, timeZone), new Date()]),
    }
  }

  private async refuseUnfunded(
    outreachId: number,
    sendSeq: number,
    reason: TextSendUnfundedReason,
    sendKey: string,
  ): Promise<RequestSendResult> {
    await this.funding.reportRefusal(outreachId, sendSeq, reason)
    return {
      audienceResolved: false,
      recipientCount: 0,
      excludedOptedOutCount: 0,
      excludedDuplicateCount: 0,
      sendKey,
      terminalReason: 'unfunded',
    }
  }

  /**
   * Resolve, scrub, capture, hand off. Idempotent: a redelivered queue
   * message reuses the CSV at `sendKey` rather than resampling a different
   * audience, and both capture writes are skipDuplicates.
   *
   * Both `excluded*` counts are byproducts of resolution, so a call that
   * reuses a previous attempt's CSV reports 0 for each and flags
   * `audienceResolved: false`. Read that flag before reading the counts.
   *
   * Never throws for a condition a retry cannot fix. The only caller is
   * the outreachTextSend job, and a throw there is a retry, so a permanent
   * fault would spend every attempt on its way to a dead letter. Those come
   * back as a `terminalReason` instead. Transient faults still throw.
   */
  async requestSend(input: RequestSendInput): Promise<RequestSendResult> {
    // Taken before any read, so every claim written after this attempt began
    // (a concurrent attempt's, never a dead one's) is at or after it.
    const attemptStartedAt = new Date()
    const { outreachId, sendSeq } = input
    // Deterministic on (outreach, send), so a redelivered queue message
    // reuses this object instead of resampling a different audience. Polls
    // keys on an estimated completion date it relies on never changing; an
    // explicit counter beats a timestamp that happens to be stable.
    const sendKey = `${resolveSendKeyPrefix()}/${outreachId}-${sendSeq}.csv`

    try {
      return await this.runSend(input, sendKey, attemptStartedAt)
    } catch (error) {
      // A 4xx out of this path describes the DATA, not the infrastructure: a
      // deleted outreach, an organization that does not exist, a saved list
      // that was removed, an audience that scrubs down to nobody. A
      // redelivery reads the same rows and fails the same way, so retrying
      // only burns the redrive budget. Everything else — S3, Slack, Prisma,
      // any 5xx — may well be transient and keeps its retry.
      if (
        !(error instanceof HttpException) ||
        error.getStatus() >= SERVER_ERROR_FLOOR
      ) {
        throw error
      }
      // Not a revert to `pending`. Nothing re-enqueues a pending row, and a
      // Serve row carries no phone list, so `pending` renders "In review" —
      // it would tell the official a human is working a send that can never
      // go out. `failed` already renders "Couldn't send".
      const inFlight = {
        in: [OutreachStatus.pending, OutreachStatus.in_progress],
      }
      await (sendSeq > FIRST_SEND_SEQ
        ? this.client.outreachPollExpansion.updateMany({
            where: { outreachId, sendSeq, status: inFlight },
            data: { status: OutreachStatus.failed },
          })
        : this.client.outreach.updateMany({
            // Null stamp: this caller's own claim was already handed back
            // (or never taken), so a stamped row is the claim of the retry
            // that took over from this attempt, and is not ours to fail.
            where: { id: outreachId, status: inFlight, sendClaimedAt: null },
            data: { status: OutreachStatus.failed },
          }))
      this.logger.error(
        { outreachId, sendSeq, sendKey, err: error },
        'Text send failed permanently; the row is now failed. It is already ' +
          'paid, so this one needs a refund decision.',
      )
      return {
        audienceResolved: false,
        recipientCount: 0,
        excludedOptedOutCount: 0,
        excludedDuplicateCount: 0,
        sendKey,
        terminalReason: 'send_failed',
      }
    }
  }

  /**
   * The send itself. Split out so `requestSend` is only the terminal-vs-
   * transient decision and this is only the happy path plus the claim.
   */
  private async runSend(
    input: RequestSendInput,
    sendKey: string,
    attemptStartedAt: Date,
  ): Promise<RequestSendResult> {
    const { outreachId, sendSeq } = input
    const { organization, official } = await this.loadSendContext(outreachId)

    // CLAIM before anything irreversible, rather than checking the status at
    // the end. A read would not be enough and the trailing CAS was not
    // enough: a candidate can cancel between the check and the handoff, and
    // by then a human has the CSV and will send it. Claiming closes that
    // window, because `cancelOutreach` refuses an `in_progress` text send
    // (only a p2p row cancels from there) — once this row reads
    // `in_progress` a cancel is refused rather than racing the send.
    //
    // The claim IS the spine advance; there is no separate "claimed" state to
    // add. A redelivered message, or a message for a canceled / unpaid /
    // already-sent row, matches nothing and does no work.
    //
    // The funding gate runs first and is repeated inside the claim's filter,
    // so a managed panel stopped between the two still matches nothing.
    const funding = await this.funding.check(outreachId, sendSeq)
    if (!funding.funded && funding.reason !== 'not_sendable') {
      return this.refuseUnfunded(outreachId, sendSeq, funding.reason, sendKey)
    }
    // Only the spine row is stamped. An expansion's recipients share the
    // outreach's `OutreachTextRecipient` rows, so "no recipients yet" cannot
    // prove an expansion has not handed off, and it is never re-claimed.
    const claimStamp = sendSeq > FIRST_SEND_SEQ ? null : new Date()
    const claimed = await (sendSeq > FIRST_SEND_SEQ
      ? this.client.outreachPollExpansion.updateMany({
          where: {
            outreachId,
            sendSeq,
            status: SENDABLE_STATUS,
            stripeCheckoutSessionId: { not: null },
          },
          data: { status: OutreachStatus.in_progress },
        })
      : this.client.outreach.updateMany({
          where: {
            id: outreachId,
            status: SENDABLE_STATUS,
            AND: [fundedTextSendWhere()],
          },
          data: {
            status: OutreachStatus.in_progress,
            sendClaimedAt: claimStamp,
          },
        }))
    const reclaimStamp =
      claimed.count === 0 && claimStamp !== null
        ? await this.reclaimAbandonedSend(outreachId, sendSeq, attemptStartedAt)
        : null
    if (claimed.count === 0 && !reclaimStamp) {
      const recheck = await this.funding.check(outreachId, sendSeq)
      if (!recheck.funded && recheck.reason !== 'not_sendable') {
        return this.refuseUnfunded(outreachId, sendSeq, recheck.reason, sendKey)
      }
      this.logger.warn(
        { outreachId, sendSeq },
        'Text send skipped: the outreach was not pending, so it is canceled, ' +
          'unpaid, or already sent. Nothing was written or handed off.',
      )
      return {
        audienceResolved: false,
        recipientCount: 0,
        excludedOptedOutCount: 0,
        excludedDuplicateCount: 0,
        sendKey,
        terminalReason: 'not_sendable',
      }
    }
    const heldStamp = reclaimStamp ?? claimStamp

    try {
      return await this.runClaimedSend(input, {
        organization,
        official,
        sendKey,
        claimStamp: heldStamp,
      })
    } catch (error) {
      // Hand the claim back so a transient fault can retry. Guarded on
      // `in_progress` and, for the spine row, on this caller's own stamp: an
      // expired attempt's late revert must not clear the claim of the retry
      // that re-claimed it. A cancel cannot have landed while the row was
      // claimed.
      // `requestSend` decides whether the retry actually happens or the row
      // goes to `failed` instead.
      await (sendSeq > FIRST_SEND_SEQ
        ? this.client.outreachPollExpansion.updateMany({
            where: {
              outreachId,
              sendSeq,
              status: OutreachStatus.in_progress,
            },
            data: { status: SENDABLE_STATUS },
          })
        : this.client.outreach.updateMany({
            where: {
              id: outreachId,
              status: OutreachStatus.in_progress,
              sendClaimedAt: heldStamp,
            },
            data: { status: SENDABLE_STATUS, sendClaimedAt: null },
          }))
      throw error
    }
  }

  /**
   * Take over a claim a dead or expired attempt left behind: the row sits
   * `in_progress` and the plain claim refuses the job's retry. The job is
   * grouped per outreach, so a job that finds the row claimed runs after the
   * attempt that claimed it died or passed its timeout, and the claim is
   * re-claimable as long as nothing downstream exists yet: no recipient rows
   * and no hand-off row. All of it is one conditional update on the exact old
   * stamp, so an expired attempt still running finds its stamp gone before
   * it posts (runClaimedSend) and cannot hand back or fail the retry's claim.
   *
   * Only a stamp older than this attempt's start is abandoned: a claim
   * written after it began belongs to a concurrent attempt that is alive.
   * Returns the fresh stamp written, or null when nothing was re-claimed.
   *
   * A row with a null stamp (claimed before the column existed) is left
   * alone; recover it by hand.
   */
  private async reclaimAbandonedSend(
    outreachId: number,
    sendSeq: number,
    attemptStartedAt: Date,
  ): Promise<Date | null> {
    const abandoned = await this.client.outreach.findFirst({
      where: {
        id: outreachId,
        status: OutreachStatus.in_progress,
        sendClaimedAt: { not: null, lt: attemptStartedAt },
      },
      select: { sendClaimedAt: true },
    })
    if (!abandoned?.sendClaimedAt) {
      return null
    }
    const claimStamp = new Date()
    const reclaimed = await this.client.outreach.updateMany({
      where: {
        id: outreachId,
        status: OutreachStatus.in_progress,
        sendClaimedAt: abandoned.sendClaimedAt,
        textRecipients: { none: {} },
        textHandoffs: { none: { sendSeq } },
        AND: [fundedTextSendWhere()],
      },
      data: { sendClaimedAt: claimStamp },
    })
    if (reclaimed.count === 0) {
      return null
    }
    this.logger.warn(
      { outreachId, abandonedClaimedAt: abandoned.sendClaimedAt },
      'Re-claimed a text send whose worker died after the claim, before ' +
        'any recipient or hand-off was written',
    )
    return claimStamp
  }

  /**
   * Everything after the claim. Split out so the claim's revert wraps the
   * whole irreversible stretch in one place rather than a catch per step.
   */
  private async runClaimedSend(
    input: RequestSendInput,
    context: {
      organization: Organization
      official: User
      sendKey: string
      claimStamp: Date | null
    },
  ): Promise<RequestSendResult> {
    const {
      outreachId,
      audience,
      message,
      imageUrl,
      scheduledLocalDate,
      sendSeq,
      paidRecipientCap,
      signal,
    } = input
    const { organization, official, sendKey, claimStamp } = context
    const organizationSlug = organization.slug
    const agentHandoff =
      input.agentHandoff ??
      (await this.resolveServeApiPlan(
        official,
        organization,
        outreachId,
        sendSeq,
        scheduledLocalDate,
      ))

    const excludePersonIds = await this.resolveOptOutScrub(organizationSlug)
    const phoneScrub = await this.resolvePhoneScrub(
      organizationSlug,
      outreachId,
    )

    const bucket = resolveBucket()
    let csv = await this.s3Service.getFile(bucket, sendKey)
    let audienceResolved = false
    let excludedDuplicateCount = 0
    let excludedOptedOutCount = 0

    if (csv) {
      this.logger.info(
        { outreachId, sendSeq, sendKey },
        'Reusing the recipient CSV from a previous attempt at this send',
      )
    } else {
      const resolved = await this.resolveAudience(
        audience,
        organization,
        excludePersonIds,
        phoneScrub,
        outreachId,
        signal,
      )
      if (resolved.recipients.length === 0) {
        // Nothing is written and nothing is handed off. A 4xx, so
        // `requestSend` lands the row in `failed` and the job completes.
        throw new BadRequestException(
          'No contacts matched this send with a valid cell phone after the ' +
            'opt-out scrub.',
        )
      }
      // NEVER EXCEED WHAT WAS AUTHORIZED. Checkout priced the audience as it
      // stood at draft; this resolution happens up to 30 days later against
      // the live list. Shrinkage is fine (it is logged as overBilledBy by
      // the job). Growth is not: it would hand fulfilment more numbers
      // than the official bought. Truncation is deliberate over refusal —
      // a paid send that reaches the people it paid for beats one that
      // reaches nobody because the list gained a row.
      // `> 0` as well as defined: a zero ceiling is never a real
      // authorization, it is a missing or miscomputed one, and truncating a
      // paid send to nobody is worse than ignoring a bad cap.
      const overCap =
        paidRecipientCap !== undefined &&
        paidRecipientCap > 0 &&
        resolved.recipients.length > paidRecipientCap
      if (overCap) {
        this.logger.warn(
          {
            outreachId,
            sendSeq,
            paidRecipientCap,
            resolvedCount: resolved.recipients.length,
          },
          'Audience grew after checkout; truncating to the paid count so the ' +
            'send cannot exceed what was authorized',
        )
      }
      const recipients = overCap
        ? resolved.recipients.slice(0, paidRecipientCap)
        : resolved.recipients

      audienceResolved = true
      excludedDuplicateCount = resolved.excludedDuplicateCount
      excludedOptedOutCount = resolved.excludedOptedOutCount
      csv = buildRecipientCsv(recipients)
      await this.s3Service.uploadFile(bucket, csv, sendKey, {
        contentType: 'text/csv',
      })
    }

    // Read the recipients back out of the CSV rather than off the resolution,
    // so the capture rows describe the file fulfilment actually receives on
    // both the fresh and the reused path.
    const captured = await this.parseRecipients(csv, outreachId)

    signal?.throwIfAborted()
    const occurredAt = new Date()
    // The hand-off row rides the recipient map's transaction: a row the agent
    // can claim must never exist without the map its replies resolve through.
    // `(outreachId, sendSeq)` is unique, so a redelivery is a no-op here too.
    await this.client.$transaction([
      ...(agentHandoff
        ? [
            this.client.outreachTextHandoff.createMany({
              data: [
                {
                  outreachId,
                  sendSeq,
                  status: OutreachHandoffStatus.queued,
                  mode: agentHandoff.mode,
                  sendAt: agentHandoff.sendAt,
                  timeZone: agentHandoff.timeZone,
                  ...(agentHandoff.handler === 'api'
                    ? {
                        handler: OutreachHandoffHandler.api,
                        apiStep: OutreachHandoffApiStep.pending,
                        recipientCsvKey: sendKey,
                        recipientCount: captured.length,
                      }
                    : { handler: OutreachHandoffHandler.agent }),
                },
              ],
              skipDuplicates: true,
            }),
          ]
        : []),
      this.client.outreachTextRecipient.createMany({
        data: captured.map((recipient) => ({
          outreachId,
          organizationSlug,
          personId: recipient.personId,
          phone: recipient.phone,
        })),
        // (outreachId, personId) is unique, so a redelivered message is a
        // no-op here rather than a duplicate.
        skipDuplicates: true,
      }),
    ])
    await this.contactInteractionTextService.createManyIdempotent(
      captured.map((recipient) => ({
        organizationSlug,
        personId: recipient.personId,
        outreachId,
        occurredAt,
      })),
    )

    // The post is the one step that cannot be taken back. An attempt that ran
    // past its job's timeout may have had its claim re-claimed by the retry;
    // the re-claim only succeeds while no recipient row exists, so by here the
    // other attempt's claim has either replaced ours (stop) or never will.
    if (claimStamp) {
      const stillHeld = await this.client.outreach.count({
        where: {
          id: outreachId,
          status: OutreachStatus.in_progress,
          sendClaimedAt: claimStamp,
        },
      })
      if (stillHeld === 0) {
        throw new Error(
          `Text send ${outreachId} lost its claim to a re-claim; not posting`,
        )
      }
    }

    await this.handoffPort.send({
      outreachId: String(outreachId),
      sendSeq,
      message,
      scheduledDate: formatScheduledDate(scheduledLocalDate),
      recipientCount: captured.length,
      csv: {
        fileContent: Buffer.from(csv),
        filename: `${official.email}-${scheduledLocalDate}-send-${sendSeq}.csv`,
      },
      imageUrl,
      officialInfo: {
        name: `${official.firstName ?? ''} ${official.lastName ?? ''}`.trim(),
        email: official.email,
        phone: official.phone ?? undefined,
      },
      agentHandoff,
    })

    return {
      audienceResolved,
      recipientCount: captured.length,
      excludedOptedOutCount,
      excludedDuplicateCount,
      sendKey,
    }
  }

  /**
   * The envelope's organization, and the person the send is from.
   *
   * The official is the organization's owner rather than
   * `ElectedOffice.userId`: every organization has exactly one owner, so the
   * lookup stays the same for a Serve org and a Win campaign org, and the
   * layer does not have to know which product it is carrying. For an elected
   * office org they are the same user.
   */
  private async loadSendContext(outreachId: number): Promise<{
    organization: Organization
    official: User
  }> {
    const outreach = await this.client.outreach.findUnique({
      where: { id: outreachId },
      select: {
        organizationSlug: true,
        campaign: { select: { organizationSlug: true } },
      },
    })
    if (!outreach) {
      throw new NotFoundException(`Outreach ${outreachId} not found`)
    }
    // Legacy Win rows carry no organizationSlug and resolve it through the
    // campaign join (see the outreach_scope_check invariant).
    const organizationSlug =
      outreach.organizationSlug ?? outreach.campaign?.organizationSlug
    if (!organizationSlug) {
      throw new BadRequestException(
        `Outreach ${outreachId} has no organization to send on behalf of`,
      )
    }

    const organization = await this.client.organization.findUnique({
      where: { slug: organizationSlug },
      include: { owner: true },
    })
    if (!organization) {
      throw new NotFoundException(
        `Organization ${organizationSlug} not found for outreach ${outreachId}`,
      )
    }

    return { organization, official: organization.owner }
  }

  /**
   * ENG-10800: a person who opted out of a past text send in this org must
   * not land on the next one.
   *
   * Unlike `P2pPhoneListUploadService.resolveOptOutScrub`, an over-cap set is
   * NOT dropped here. That cap exists because Win sends the ids to people-api
   * as an id filter; the saved-filter branch below applies this set
   * in-process instead, so the vendor limit does not apply and a large org
   * gets a real scrub rather than none. The only remaining truncation is the
   * `LIMIT` inside `findOptedOutPersonIds`, which is loud rather than silent.
   */
  private async resolveOptOutScrub(
    organizationSlug: string,
  ): Promise<Set<string>> {
    const optedOutIds =
      await this.contactInteractionTextService.findOptedOutPersonIds(
        organizationSlug,
      )
    if (optedOutIds.length > MAX_RESOLVED_ID_SET_SIZE) {
      this.logger.warn(
        { organizationSlug, optedOutCount: optedOutIds.length },
        'Opt-out set hit the query limit — the scrub is still applied but ' +
          'may be incomplete for this send',
      )
    }
    return new Set(optedOutIds)
  }

  private async resolvePhoneScrub(
    organizationSlug: string,
    outreachId: number,
  ): Promise<PhoneScrub> {
    const outreach = await this.client.outreach.findUnique({
      where: { id: outreachId },
      select: { asksToJoinCivicPanel: true },
    })
    const [optedOut, invited] = await Promise.all([
      this.contactInteractionTextService.findOptedOutPhones(organizationSlug),
      outreach?.asksToJoinCivicPanel
        ? this.invitedPhones(organizationSlug, outreachId)
        : [],
    ])
    return { optedOut: toPhoneKeys(optedOut), invited: toPhoneKeys(invited) }
  }

  private async invitedPhones(
    organizationSlug: string,
    outreachId: number,
  ): Promise<string[]> {
    const rows = await this.client.$queryRaw<{ phone: string }[]>(Prisma.sql`
      SELECT DISTINCT recipient.phone
      FROM outreach_text_recipient recipient
      JOIN outreach ON outreach.id = recipient.outreach_id
      WHERE recipient.organization_slug = ${organizationSlug}
      AND outreach.asks_to_join_civic_panel
      AND recipient.outreach_id <> ${outreachId}
    `)
    return rows.map((row) => row.phone)
  }

  private resolveAudience(
    audience: TextDeliveryAudience,
    organization: Organization,
    excludePersonIds: Set<string>,
    phoneScrub: PhoneScrub,
    outreachId: number,
    signal: AbortSignal | undefined,
  ): Promise<ResolvedAudience> {
    return audience.kind === 'savedFilter'
      ? this.resolveSavedFilterAudience(
          audience.voterFileFilterId,
          organization,
          excludePersonIds,
          phoneScrub,
          signal,
        )
      : this.resolveSampleAudience(
          audience,
          organization,
          excludePersonIds,
          phoneScrub,
          outreachId,
        )
  }

  /** SMS today, polls later. */
  private async resolveSavedFilterAudience(
    voterFileFilterId: number,
    organization: Organization,
    excludePersonIds: Set<string>,
    phoneScrub: PhoneScrub,
    signal: AbortSignal | undefined,
  ): Promise<ResolvedAudience> {
    const filter =
      await this.voterFileFilterService.findByIdAndOrganizationSlug(
        voterFileFilterId,
        organization.slug,
      )
    if (!filter) {
      throw new BadRequestException(
        'Saved list not found for this organization',
      )
    }
    const filterInput: ContactsFilterResolutionInput = filter

    const recipients: ResolvedRecipient[] = []
    let excludedOptedOutCount = 0
    let excludedInvitedCount = 0

    // `for await...of` discards a generator's RETURN value, and the duplicate
    // count is the return value — drive the iterator by hand.
    const resolution = resolveFilterAudience(this.contactsService, {
      filterInput,
      organization,
      dataset: await this.contactsService.resolvePeopleDataset(organization),
      // Empty on purpose, with the scrub applied through `isEligible`
      // instead. Handing the ids to people-api as an exclusion filter means
      // those rows never come back, so the layer can only ever report how
      // many people the ORG has opted out — not how many THIS audience lost,
      // which is the number the official is shown before paying. Scrubbing
      // in-process is what makes the honest count computable. It also drops
      // the vendor's id-filter cap (a big org is scrubbed rather than
      // skipped) and the id-set contention `excludePersonIdsFromResolution`
      // warns about. The cost is that opted-out rows are paged over before
      // being discarded.
      excludePersonIds: new Set(),
      // No deadline on this path — neither guard: no timeBudgetMs is passed
      // (nothing is waiting for a response, so a resolution that takes four
      // minutes is fine) and the pre-flight cap is off. The send is already
      // paid for and running off a queue, so the page-1 pre-flight's
      // speed-for-precision trade is the wrong way round here. It reads the MATCHED count, and this caller's
      // matched-minus-resolved gap is routinely the size of the org's opt-out
      // set (scrubbed below rather than in the query), so the pre-flight would
      // refuse sends that resolve well under the cap and complete fine — and a
      // 4xx out of here marks a PAID outreach permanently `failed`. The in-loop
      // cap still enforces the audience's actual size.
      skipPreflightCap: true,
      // Runs after the cell-phone check and before dedupe/cap, so an
      // opted-out person neither claims a phone number nor spends a
      // recipient — the same position the upstream filter had.
      isEligible: (person) => {
        const phone = phoneDigitsKey(person.cellPhone)
        if (
          excludePersonIds.has(person.id) ||
          (phone !== null && phoneScrub.optedOut.has(phone))
        ) {
          excludedOptedOutCount += 1
          return false
        }
        if (phone !== null && phoneScrub.invited.has(phone)) {
          excludedInvitedCount += 1
          return false
        }
        return true
      },
      limitExceededMessage:
        'This list is over the recipient limit for one send — narrow it and ' +
        'try again.',
    })
    let next = await resolution.next()
    while (!next.done) {
      signal?.throwIfAborted()
      recipients.push(toRecipient(next.value))
      next = await resolution.next()
    }

    return {
      recipients,
      excludedDuplicateCount:
        next.value.excludedDuplicatePhoneCount + excludedInvitedCount,
      excludedOptedOutCount,
    }
  }

  /**
   * District-wide random sample, with `hasCellPhone` forced inside
   * `sampleContacts`. Polls are the caller: a self-serve poll that asks for a
   * random sample of the district rather than a saved list.
   */
  private async resolveSampleAudience(
    audience: Extract<TextDeliveryAudience, { kind: 'sample' }>,
    organization: Organization,
    excludePersonIds: Set<string>,
    phoneScrub: PhoneScrub,
    outreachId: number,
  ): Promise<ResolvedAudience> {
    // The sample branch keeps sending exclusions UPSTREAM, unlike the filter
    // branch. A sample is a request for N people, so the scrub has to narrow
    // the pool the sample is drawn FROM; scrubbing afterwards would return
    // fewer than N. The one exception is the phone scrub below: people-api
    // cannot filter by number, so a voter whose number opted out under
    // another record is dropped after the draw, and only those count in
    // `excludedOptedOutCount` here.
    //
    // The exclusion list rides to people-api as an id filter, which caps it
    // at `MAX_ID_FILTER_VALUES`; a poll's org will not reach that.
    const excludeIds = [
      ...new Set([...excludePersonIds, ...(audience.excludePersonIds ?? [])]),
    ]

    // The upstream draw throws when the pool minus the exclusions is smaller
    // than the size asked for, and a throw here lands a PAID send in
    // `failed`. A poll sized to the whole pool hits it whenever somebody
    // opts out while it sits in review, so ask for what is still reachable.
    // Same arithmetic as `samplePeople`, so the two cannot disagree.
    const { totalConstituentsWithCellPhone } =
      await this.contactsService.getDistrictStats(organization)
    const remaining =
      totalConstituentsWithCellPhone -
      Math.min(excludeIds.length, totalConstituentsWithCellPhone)
    const size = Math.min(audience.size, remaining)
    if (size < audience.size) {
      this.logger.warn(
        { outreachId, requested: audience.size, delivered: size },
        'Sample pool shrank since checkout; sending to what is still ' +
          'reachable, so the send is short of what was paid for',
      )
    }
    if (size < 1) {
      return {
        recipients: [],
        excludedDuplicateCount: 0,
        excludedOptedOutCount: 0,
      }
    }

    const sample = await this.contactsService.sampleContacts(
      { size, excludeIds },
      organization,
    )

    const alreadyAsked = new Set(audience.excludePersonIds)
    const overlap = sample.filter((person) => alreadyAsked.has(person.id))
    if (overlap.length > 0) {
      this.logger.error(
        { outreachId, overlapCount: overlap.length },
        'Sample drew people an earlier send already reached; the exclusion ' +
          'did not hold',
      )
    }

    // Dedupe by phone here too, for the same reason the filter branch does:
    // the capture row is a phone-to-person map, and two people on one number
    // make an inbound reply unattributable.
    const seenPhones = new Set<string>()
    const recipients: ResolvedRecipient[] = []
    let excludedDuplicateCount = 0
    let excludedOptedOutCount = 0
    for (const person of sample) {
      if (!person.cellPhone) continue
      const phone = phoneDigitsKey(person.cellPhone)
      if (phone !== null && phoneScrub.optedOut.has(phone)) {
        excludedOptedOutCount += 1
        continue
      }
      if (
        seenPhones.has(person.cellPhone) ||
        (phone !== null && phoneScrub.invited.has(phone))
      ) {
        excludedDuplicateCount += 1
        continue
      }
      seenPhones.add(person.cellPhone)
      recipients.push(toRecipient({ ...person, cellPhone: person.cellPhone }))
    }

    return { recipients, excludedDuplicateCount, excludedOptedOutCount }
  }

  /**
   * The CSV back as capture rows. Phones are normalized because the inbound
   * side looks a reply up by number, and a row we cannot key on is worse than
   * no row — skipped and logged rather than thrown, so one malformed line
   * cannot block the whole send. (`normalizePhoneNumber` throws on anything
   * that is not ten digits, which is why the call is guarded.)
   */
  private async parseRecipients(
    csv: string,
    outreachId: number,
  ): Promise<{ personId: string; phone: string }[]> {
    const rows = await parseCsv<{ id?: string; cellPhone?: string }>(csv)
    const captured: { personId: string; phone: string }[] = []
    let skipped = 0
    for (const row of rows) {
      if (!row.id || !row.cellPhone) {
        skipped += 1
        continue
      }
      let phone: string
      try {
        phone = normalizePhoneNumber(row.cellPhone)
      } catch {
        skipped += 1
        continue
      }
      captured.push({ personId: row.id, phone })
    }
    if (skipped > 0) {
      this.logger.warn(
        { outreachId, skipped },
        'Recipient CSV rows without an id or a usable phone were not captured',
      )
    }
    return captured
  }
}
