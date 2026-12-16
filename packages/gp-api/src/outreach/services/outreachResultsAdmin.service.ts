import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { addBusinessDays, isAfter, parseISO } from 'date-fns'
import type {
  OutreachAwaitingResultsItem,
  ResultsInboxKind,
  OutreachAwaitingResultsResponse,
  OutreachResultsParseReport,
  OutreachResultsTarget,
  OutreachResultsUploadRequest,
} from '@goodparty_org/contracts'
import {
  OutreachHandoffStatus,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
} from '@/generated/prisma'
import { AnalyticsService } from '@/analytics/analytics.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { JobsService } from '@/jobs/jobs.service'
import {
  hasWords,
  textRepliesWhere,
} from '@/constituentFeedback/services/feedbackReport.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { EVENTS } from '@/vendors/segment/segment.types'
import {
  checkResultsCsv,
  NO_USABLE_ROWS_MESSAGE,
  type SkippedResultsRow,
} from '../util/outreachResultsCsv.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { FeedbackSynthesisService } from '@/constituentFeedback/services/feedbackSynthesis.service'
import { PriorityAnswerCodingService } from '@/priorities/services/priorityAnswerCoding.service'
import { OutreachTextIngestService } from './outreachTextIngest.service'
import { OutreachPanelRepliesService } from './outreachPanelReplies.service'
import { OutreachSendDateService } from './outreachSendDate.service'

/**
 * The staff side of the inbound half: a results inbox and a per-send upload,
 * both M2MOnly-gated, both consumed by gp-admin's
 * `/dashboard/outreach-results` pages.
 *
 * This replaces the `aws s3 cp` line fulfilment runs today. The identity of
 * the send travels to the human (a button in the Slack message) instead of
 * being recalled by them, and the file is reported on before it is
 * committed, because silent partial failure is the failure mode of the path
 * being retired.
 *
 * **Two products, one surface.** The route is kind-discriminated: an `sms`
 * id runs the reply ingest below, and a `poll` id writes the file verbatim to
 * `input/<pollId>.csv`, the exact key the analysis pipeline's S3 notification
 * watches. Nothing downstream of that object changes, so the pipeline cannot
 * tell an upload here from the `aws s3 cp` a human used to run.
 *
 * That CLI line stays in the poll Slack message underneath the link, marked
 * as a backup for a day this page is unavailable. It is not the path we want
 * used: `cp` writes whatever it is handed, where this one validates the file
 * and reports on it before anything reaches the pipeline.
 *
 * Nothing here re-implements the ingest. Grouping, phone-to-person mapping
 * with the People DB fallback, the single opt-out predicate, the idempotent
 * writes and the status CAS all live in OutreachTextIngestService, which is
 * shared with the analysis pipeline's producer. This service parses a file
 * and hands over rows.
 *
 * See docs/features/serve-sms.md, "Layer 1: Delivery", Inbound.
 */

const FIRST_SEND_SEQ = 1

// How long after the send fulfilment is expected to have results back. The
// same three business days polls quotes as its estimated completion
// (`estimatedCompletionDate` in polls.service.ts), so the two Serve products
// make one promise rather than two.
const RESULTS_EXPECTED_BUSINESS_DAYS = 3

/**
 * The only two spine states a send may take results in, and the reason the
 * upload path is guarded where `getTarget` is not.
 *
 * `in_progress` is what the delivery layer's claim CAS leaves behind at
 * handoff; `completed` is what this ingest's own CAS leaves behind once
 * results have landed, and it stays uploadable because a re-upload is
 * idempotent. Everything else — `pending`, `pending_payment`, `paid`,
 * `canceled`, `denied` — describes a send that has NOT been dispatched.
 *
 * Without this guard an M2M-only caller could upload against a draft. The
 * ingest would find no recipient map, fall through to the People DB
 * fallback, and attribute the replies to real constituents anyway: message
 * rows written, reply and opt-out events applied to their CRM interaction
 * rows, and the next send's opt-out scrub poisoned — all for a send nobody
 * ever received. `advanceToCompleted`'s CAS refuses the status flip at the
 * very end, but by then every one of those writes is committed, so the CAS
 * is not a substitute for refusing the upload up front.
 */
const UPLOADABLE_STATUSES = [
  OutreachStatus.in_progress,
  OutreachStatus.completed,
] as const

// A Serve poll is a text send with a question, so its replies take the same
// upload path.
const RESULTS_OUTREACH_TYPES = [OutreachType.text, OutreachType.poll]

// Only the delivery layer's own producer label reaches the ingest: A6 types
// `sourceLabel` as a closed union of producers, and the request's free-text
// label names a person, not a producer. The person is recorded in this
// service's log line instead — see `logIngest`.
const INGEST_SOURCE = 'staff_upload' as const

// Everything the awaiting-results item is derived from, plus the two fields
// only the upload page needs. One shape for both reads: the extra two columns
// cost nothing and a second select would be a second thing to keep in step.
const SEND_SELECT = {
  id: true,
  name: true,
  status: true,
  outreachType: true,
  organizationSlug: true,
  scheduledLocalDate: true,
  sentOn: true,
  date: true,
  message: true,
  imageUrl: true,
  campaign: { select: { organizationSlug: true } },
  managedPanelWave: { select: { id: true, enrollmentId: true } },
} as const

interface SendRow {
  id: number
  name: string | null
  status: OutreachStatus | null
  outreachType: OutreachType
  organizationSlug: string | null
  scheduledLocalDate: string | null
  sentOn: string | null
  date: Date | null
  message: string | null
  imageUrl: string | null
  campaign: { organizationSlug: string | null } | null
  managedPanelWave: { id: string; enrollmentId: string } | null
}

@Injectable()
export class OutreachResultsAdminService extends createPrismaBase(
  MODELS.Outreach,
) {
  constructor(
    private readonly ingest: OutreachTextIngestService,
    private readonly panelReplies: OutreachPanelRepliesService,
    private readonly s3Service: S3Service,
    private readonly moduleRef: ModuleRef,
    private readonly analytics: AnalyticsService,
    private readonly jobs: JobsService,
    private readonly sendDate: OutreachSendDateService,
  ) {
    super()
  }

  /**
   * A poll's results go to S3 and nowhere else. This is the whole poll
   * branch of the upload, and it is deliberately tiny: the object landing
   * under `input/` is what an existing S3 notification watches for, which
   * fires a Lambda, which starts the Step Function, which runs the Fargate
   * analysis. None of that changes — this replaces the human running
   * `aws s3 cp`, and nothing else about how a poll is processed.
   *
   * Byte-for-byte what fulfilment produced. We parse the file to REPORT on
   * it, never to transform it: the pipeline does its own parsing with its
   * own expectations, and handing it a re-serialized file would make this
   * service a second author of a format it does not own.
   */
  private async writePollResultsToPipeline(
    pollId: string,
    csv: string,
  ): Promise<void> {
    const bucket = process.env.SERVE_ANALYSIS_BUCKET_NAME
    if (!bucket) {
      throw new Error(
        'SERVE_ANALYSIS_BUCKET_NAME is required to accept poll results',
      )
    }
    // The exact key the Slack message's CLI line names, because the
    // notification filter is `input/` + `.csv` and the pipeline reads the
    // poll id back out of the object key.
    await this.s3Service.uploadFile(bucket, csv, `input/${pollId}.csv`, {
      contentType: 'text/csv',
    })
  }

  /**
   * The work queue: every text send that has been handed to fulfilment and
   * has not come back yet. It doubles as the way in when the Slack message
   * has scrolled away, which is the point — "we never got results back" is
   * otherwise invisible rather than merely late.
   *
   * `textRecipients: { some: {} }` is the handoff test, not the status: the
   * spine reads `in_progress` from the moment delivery CLAIMS the row, a
   * beat before it resolves the audience, and a claim that then fails is
   * reverted. The recipient map is only written once the CSV exists, so its
   * presence is what actually means "a human has this send".
   */
  async listAwaiting(): Promise<OutreachAwaitingResultsResponse> {
    const [sends, polls] = await Promise.all([
      this.listAwaitingSends(),
      this.listAwaitingPolls(new Date()),
    ])
    return {
      // Oldest first across BOTH products: a queue is read top-down and the
      // work waiting longest is the one at risk of being forgotten, whether
      // it is a text send or a poll. Sorting per-product would bury an old
      // poll under fresh sends.
      items: [...sends, ...polls].sort(
        (a, b) => (a.sentAt?.getTime() ?? 0) - (b.sentAt?.getTime() ?? 0),
      ),
    }
  }

  private async listAwaitingSends(): Promise<OutreachAwaitingResultsItem[]> {
    const sends = await this.model.findMany({
      where: {
        status: OutreachStatus.in_progress,
        outreachType: { in: RESULTS_OUTREACH_TYPES },
        textRecipients: { some: {} },
      },
      select: SEND_SELECT,
    })
    if (sends.length === 0) return []

    const stats = await this.recipientStats(sends.map((send) => send.id))
    return sends
      .map((send) => this.toAwaitingItem(send, stats.get(send.id)))
      .filter((item): item is OutreachAwaitingResultsItem => item !== null)
  }

  /**
   * Polls awaiting results, in the same inbox as the text sends. One queue,
   * because fulfilment does one job and should not have to remember which
   * product a Slack message was about.
   *
   * "Awaiting" is `isCompleted: false` past its scheduled date. A poll has
   * no spine status and no recipient map — the only thing that marks it
   * done is the analysis pipeline writing back, which flips `isCompleted`
   * and fills `responseCount`. So an incomplete poll whose send date has
   * passed is exactly a poll whose results have not come back.
   */
  private async listAwaitingPolls(
    now: Date,
  ): Promise<OutreachAwaitingResultsItem[]> {
    const polls = await this.client.poll.findMany({
      where: { isCompleted: false, scheduledDate: { lte: now } },
      select: {
        id: true,
        name: true,
        targetAudienceSize: true,
        scheduledDate: true,
        estimatedCompletionDate: true,
        electedOffice: { select: { organizationSlug: true } },
      },
    })
    return polls.flatMap((poll) => {
      const organizationSlug = poll.electedOffice?.organizationSlug
      if (!organizationSlug) {
        // Same treatment as a scopeless send: omitted rather than shown
        // without an owner, because the inbox is read per organization.
        this.logger.warn(
          { pollId: poll.id },
          '[Outreach Results] poll has no organization scope; omitting from the results queue',
        )
        return []
      }
      return [
        {
          kind: 'poll' as const,
          id: poll.id,
          name: poll.name,
          organizationSlug,
          outreachType: 'poll',
          // The audience it was sent to. A poll has no per-person recipient
          // rows, so this is the closest true number — and it is what the
          // operator recognizes the poll by.
          recipientCount: poll.targetAudienceSize,
          sentAt: poll.scheduledDate,
          expectedBy: poll.estimatedCompletionDate,
        },
      ]
    })
  }

  /**
   * What the upload page shows before it accepts anything, so the operator
   * can tell they are on the right send. Deliberately not filtered by
   * status: re-upload is idempotent server-side, so a send that already has
   * results stays openable and says so through `resultsReceivedAt`.
   */
  async getTarget(outreachId: number): Promise<OutreachResultsTarget> {
    const send = await this.requireTextSend(outreachId)
    const stats = await this.recipientStats([outreachId])
    const item = this.toAwaitingItem(send, stats.get(outreachId))
    if (!item) {
      // Unreachable in practice: the delivery layer refuses a send with no
      // organization, so a row that reached fulfilment always has one.
      throw new NotFoundException(
        `Outreach ${outreachId} has no organization scope`,
      )
    }
    return {
      ...item,
      message: send.message,
      imageUrl: send.imageUrl,
      resultsReceivedAt: await this.resultsReceivedAt(outreachId),
      sendDate: await this.sendDate.readFor(outreachId),
    }
  }

  /**
   * Parse the file, then hand the rows to the shared ingest.
   *
   * The request carries raw CSV text rather than parsed rows, and this is
   * where it is read. gp-admin parses too, but that is a preflight that
   * saves the operator a round trip: this endpoint is M2MOnly-gated and
   * reachable by an M2M token that never loaded the page, so the file is
   * checked again here and nothing the page computed is trusted.
   *
   * `matched` / `unmatched` / `optOuts` are not ours to compute either —
   * they need the recipient map and the one opt-out predicate, both of
   * which live in the ingest.
   */
  /**
   * The poll half of the one upload path. Same page, same button, same
   * report shape — the operator does not need to know which product they
   * are looking at, which is the point of unifying the surface.
   *
   * What differs is everything after validation. An SMS file is INGESTED:
   * parsed into rows, matched against the recipient map, written as
   * messages and CRM events. A poll file is FORWARDED: the bytes go to
   * `input/<pollId>.csv` and the existing pipeline takes over, exactly as
   * it did when a human ran `aws s3 cp`. We never write poll rows here.
   *
   * So `matched` / `unmatched` / `optOuts` are null for a poll rather than
   * zero. There is no recipient map to match against and no opt-out
   * predicate run, and reporting 0 would read as "nobody replied" when the
   * truth is "that question is not ours to answer" — the pipeline answers
   * it later, asynchronously, by writing PollIssues.
   */
  /**
   * The two entry points the controller actually calls. Everything above is
   * one product or the other; these are the seam where the single upload
   * path picks which.
   *
   * An SMS id arrives as a string off the URL and is parsed here rather
   * than by a pipe, because the pipe would have to run before we know which
   * kind we are dealing with — and a uuid through ParseIntPipe is a 400
   * about the wrong thing.
   */
  private parseSendId(id: string): number {
    const outreachId = Number(id)
    if (!Number.isInteger(outreachId) || outreachId <= 0) {
      throw new BadRequestException(`"${id}" is not an outreach id`)
    }
    return outreachId
  }

  async getTargetByKind(
    kind: ResultsInboxKind,
    id: string,
  ): Promise<OutreachResultsTarget> {
    return kind === 'poll'
      ? this.getPollTarget(id)
      : this.getTarget(this.parseSendId(id))
  }

  async uploadByKind(
    kind: ResultsInboxKind,
    id: string,
    input: OutreachResultsUploadRequest,
  ): Promise<OutreachResultsParseReport> {
    return kind === 'poll'
      ? this.uploadPollResults(id, input)
      : this.upload(this.parseSendId(id), input)
  }

  /**
   * What the upload page shows for a poll, in the same shape it shows a
   * send — the operator should not be able to tell from the page which
   * product they are on, only from the content.
   *
   * `message` is the poll's question, which is the thing fulfilment
   * actually sent and therefore the thing they can recognize.
   */
  async getPollTarget(pollId: string): Promise<OutreachResultsTarget> {
    const poll = await this.client.poll.findUnique({
      where: { id: pollId },
      select: {
        id: true,
        name: true,
        messageContent: true,
        imageUrl: true,
        targetAudienceSize: true,
        scheduledDate: true,
        estimatedCompletionDate: true,
        completedDate: true,
        electedOffice: { select: { organizationSlug: true } },
      },
    })
    if (!poll) throw new NotFoundException(`No poll ${pollId}`)
    const organizationSlug = poll.electedOffice?.organizationSlug
    if (!organizationSlug) {
      throw new NotFoundException(`Poll ${pollId} has no organization scope`)
    }
    return {
      kind: 'poll',
      id: poll.id,
      name: poll.name,
      organizationSlug,
      outreachType: 'poll',
      recipientCount: poll.targetAudienceSize,
      sentAt: poll.scheduledDate,
      expectedBy: poll.estimatedCompletionDate,
      message: poll.messageContent,
      imageUrl: poll.imageUrl,
      // A poll has no per-send results row; the pipeline marks it done by
      // filling completedDate, so that is what "results are in" means here.
      resultsReceivedAt: poll.completedDate,
    }
  }

  async uploadPollResults(
    pollId: string,
    input: OutreachResultsUploadRequest,
  ): Promise<OutreachResultsParseReport> {
    const poll = await this.client.poll.findUnique({
      where: { id: pollId },
      select: { id: true, isCompleted: true, scheduledDate: true },
    })
    if (!poll) throw new NotFoundException(`No poll ${pollId}`)
    // The inbox only lists polls whose send date has passed, but the inbox is
    // not the only way in: this route is reachable by URL and by an M2M token
    // that never loaded the page. Results for a poll that has not gone out
    // cannot exist, so accepting them would start a Fargate run over a file
    // that is either someone else's or a mistake.
    if (isAfter(poll.scheduledDate, new Date())) {
      throw new ConflictException(
        `Poll ${pollId} has not been sent yet. Nothing was written.`,
      )
    }
    // The SMS path lets a completed send be re-uploaded because its ingest
    // CAS makes that idempotent. This path is not idempotent in the same
    // way: S3 fires ObjectCreated whether or not the bytes changed, so a
    // second upload re-runs the whole Fargate analysis. That is slow, it
    // costs money, and because the analysis is an LLM run it can return
    // DIFFERENT themes — so the official's issues would silently change
    // under them for a poll they already read.
    //
    // Refused rather than de-duplicated, because a re-analysis is sometimes
    // legitimately wanted (fulfilment returned the wrong file) and this
    // service cannot tell that from a double-click. Making it explicit is
    // its own change; silently re-running it is the thing to avoid now.
    if (poll.isCompleted) {
      throw new ConflictException(
        `Poll ${pollId} already has results. Uploading again would re-run ` +
          'the analysis and could change the themes already published. ' +
          'Nothing was written.',
      )
    }

    // Validated for the same reason the SMS path is: a truncated or
    // wrong-shaped file caught here costs a second, and caught by the
    // pipeline costs a Fargate run and a confusing empty result. The parse
    // is a REPORT on the bytes, never a rewrite of them.
    const parsed = checkResultsCsv(input)
    if (!parsed.ok) throw new BadRequestException(parsed.error)
    if (parsed.rows.length === 0) {
      throw new BadRequestException(NO_USABLE_ROWS_MESSAGE)
    }

    if (!input.dryRun) {
      await this.writePollResultsToPipeline(pollId, input.csv)
    }

    this.logger.info(
      {
        pollId,
        fileName: input.fileName,
        sourceLabel: input.sourceLabel,
        rowsParsed: parsed.rows.length,
        outboundRows: parsed.outboundRows,
        skippedRows: parsed.skipped.length,
        dryRun: input.dryRun,
      },
      '[Outreach Results] poll results forwarded to the analysis pipeline',
    )

    return {
      rowsParsed: parsed.rows.length,
      outboundRows: parsed.outboundRows,
      matched: null,
      unmatched: null,
      optOuts: null,
      committed: !input.dryRun,
    }
  }

  async upload(
    outreachId: number,
    input: OutreachResultsUploadRequest,
  ): Promise<OutreachResultsParseReport> {
    const send = await this.requireDispatchedSend(outreachId)

    const parsed = checkResultsCsv(input)
    if (!parsed.ok) throw new BadRequestException(parsed.error)
    // A civic panel wave nobody answered still has to be marked uploaded, or
    // the next wave waits on it: its file holds only the outbound rows.
    const quietWave =
      parsed.rows.length === 0 &&
      parsed.outboundRows > 0 &&
      send.managedPanelWave !== null
    if (parsed.rows.length === 0 && !quietWave) {
      throw new BadRequestException(NO_USABLE_ROWS_MESSAGE)
    }

    // The ingest completes a send only on rows it wrote, so a quiet wave's
    // send is completed here, or it would sit in the results inbox.
    if (quietWave && !input.dryRun) {
      await this.model.updateMany({
        where: { id: outreachId, status: OutreachStatus.in_progress },
        data: { status: OutreachStatus.completed },
      })
    }
    const result = quietWave
      ? {
          rowsParsed: 0,
          matched: 0,
          unmatched: 0,
          optOuts: 0,
          committed: !input.dryRun,
        }
      : await this.ingest.ingestReplies({
          outreachId,
          rows: parsed.rows,
          sourceLabel: INGEST_SOURCE,
          dryRun: input.dryRun,
        })

    this.logIngest(outreachId, input, parsed.skipped, result.committed)

    // The replies are on disk: a Serve send's can be grouped into themes
    // now, the way a turf's notes are when it is marked done. Fire-and-
    // forget, resolved lazily like the turf's and the list's triggers. The
    // upload has already committed, so nothing here may fail it. A Win send
    // (campaign-scoped) is never an effort; its replies come back as
    // timestamps, not words.
    if (
      result.committed &&
      !quietWave &&
      send.organizationSlug &&
      send.campaign === null
    ) {
      const organizationSlug = send.organizationSlug
      try {
        this.moduleRef
          .get(FeedbackSynthesisService, { strict: false })
          .requestRunOnEffortCompleted({ organizationSlug, outreachId })
      } catch (err) {
        this.logger.error(
          { err, organizationSlug, outreachId },
          'Could not start synthesis for a text send with results',
        )
      }
      // A priority send's replies are coded against its question now too.
      // The service skips a send on no priority.
      try {
        this.moduleRef
          .get(PriorityAnswerCodingService, { strict: false })
          .codeOutreachInBackground(outreachId)
      } catch (err) {
        this.logger.error(
          { err, organizationSlug, outreachId },
          'Could not start coding answers for a text send with results',
        )
      }
    }

    // Only the stamps: the wave job closes the wave, because no request may
    // reach `claimFree` (adr/2026-10-22-managed-panel-free-sends-and-guards).
    if (result.committed && send.managedPanelWave !== null) {
      await this.panelReplies.openAgentReplyWindow(
        outreachId,
        parsed.firstOutboundAt,
      )
      await this.client.managedPanelWave.updateMany({
        where: { id: send.managedPanelWave.id, repliesUploadedAt: null },
        data: { repliesUploadedAt: new Date() },
      })
      await this.client.outreachTextHandoff.updateMany({
        where: {
          outreachId,
          sendSeq: FIRST_SEND_SEQ,
          status: OutreachHandoffStatus.queued,
        },
        data: {
          status: OutreachHandoffStatus.replies_submitted,
          repliesSubmittedAt: new Date(),
        },
      })
    }

    if (
      result.committed &&
      input.final === true &&
      send.organizationSlug &&
      send.campaign === null
    ) {
      await this.markResultsFinal(outreachId)
    }

    if (
      result.committed &&
      parsed.firstOutboundAt !== null &&
      send.managedPanelWave === null &&
      send.organizationSlug &&
      send.campaign === null
    ) {
      await this.sendDate.fillFromResults(outreachId, parsed.firstOutboundAt)
    }

    // A row the parse threw out (a blank phone cell, an unreadable
    // timestamp) never reached the ingest, so the ingest cannot count it.
    // Fold those in here rather than quietly reporting a smaller file than
    // the operator uploaded: a row with no phone matched nobody, which is
    // what `unmatched` means, and counting it in both keeps the ingest's
    // invariant `matched + unmatched === rowsParsed` true of the report.
    //
    // Outbound rows are NOT folded in. They are the official's own message,
    // one per recipient, so on a 32-person send they outnumber the replies
    // three to one — counting them as unmatched reported 33 unmatched rows
    // when exactly one reply came from a number not on the send, which is
    // the number an operator acts on. They get their own count instead.
    return {
      rowsParsed: result.rowsParsed + parsed.skipped.length,
      outboundRows: parsed.outboundRows,
      matched: result.matched,
      unmatched: result.unmatched + parsed.skipped.length,
      optOuts: result.optOuts,
      committed: result.committed,
    }
  }

  // Claimed on the column, so a second final file tells nobody twice. The
  // event is what HubSpot sends the official's email and text from, and it
  // goes out from a job queued with the claim: Segment delivers in the
  // background, so the job waits for delivery and retries until it lands.
  private async markResultsFinal(outreachId: number): Promise<void> {
    await this.client.$transaction(async (tx) => {
      const { count } = await tx.outreach.updateMany({
        where: { id: outreachId, resultsFinalAt: null },
        data: { resultsFinalAt: new Date() },
      })
      if (count === 0) return
      await this.jobs.send('serveOutreachResultsReady', { outreachId }, { tx })
    })
  }

  // The serveOutreachResultsReady job's worker. The fixed messageId makes a
  // retry after a lost acknowledgement one event downstream.
  async sendResultsReady(job: JobRun<{ outreachId: number }>): Promise<void> {
    const { outreachId } = job.data
    const send = await this.model.findUniqueOrThrow({
      where: { id: outreachId },
      select: {
        priorityId: true,
        organization: { select: { ownerId: true } },
      },
    })
    if (!send.organization) {
      throw new Error(`Outreach ${outreachId} has no organization`)
    }
    const replies = await this.client.pollIndividualMessage.findMany({
      where: textRepliesWhere(outreachId),
      select: { personId: true, content: true },
    })
    const people = new Set(
      replies.filter(hasWords).map((reply) => reply.personId),
    )
    await this.analytics.track(
      send.organization.ownerId,
      EVENTS.ServeOutreach.ResultsReady,
      {
        outreachId,
        priorityId: send.priorityId,
        path: send.priorityId
          ? `/dashboard/priorities/${send.priorityId}/results`
          : `/dashboard/issue-capture/${outreachId}`,
        peopleCount: people.size,
      },
      undefined,
      `serve-outreach-results-ready:${outreachId}`,
      { awaitDelivery: true },
    )
  }

  /**
   * 404 rather than 400 for anything that is not a text or Serve poll send:
   * from the results surface's point of view such an id names nothing. A 400
   * would read as "your file was wrong", which would send the operator
   * looking at the file instead of at the link they followed.
   */
  private async requireTextSend(outreachId: number): Promise<SendRow> {
    const send = await this.model.findFirst({
      where: { id: outreachId, outreachType: { in: RESULTS_OUTREACH_TYPES } },
      select: SEND_SELECT,
    })
    if (!send) {
      throw new NotFoundException(`No text outreach ${outreachId}`)
    }
    return send
  }

  /**
   * The upload's extra gate: a send that fulfilment never received cannot
   * have results. 409 rather than 404 or 400 — the send exists and the file
   * may be perfectly good, it is the send that is in the wrong state, and
   * saying so is what stops the operator re-checking a file that was never
   * the problem.
   *
   * Two conditions, because neither alone is the handoff. The status is the
   * durable answer; the recipient map closes the window between the claim
   * CAS and the map being written, which is the only moment an `in_progress`
   * send has nothing for a reply phone to match against.
   */
  private async requireDispatchedSend(outreachId: number): Promise<SendRow> {
    const send = await this.requireTextSend(outreachId)
    if (!UPLOADABLE_STATUSES.some((status) => status === send.status)) {
      throw new ConflictException(
        `Outreach ${outreachId} has not been sent yet, so it cannot have ` +
          'results. Nothing was written.',
      )
    }
    const dispatched = await this.client.outreachTextRecipient.findFirst({
      where: { outreachId },
      select: { id: true },
    })
    if (!dispatched) {
      throw new ConflictException(
        `Outreach ${outreachId} has no recipients on record, so fulfilment ` +
          'has not received it yet. Nothing was written.',
      )
    }
    return send
  }

  /**
   * One grouped read for the whole queue: the recipient map is both the
   * count fulfilment was given and the record of when they were given it.
   * There is no `sentAt` column on the spine — `date` is null for a Serve
   * send, which fixes 11am local rather than storing an instant.
   */
  private async recipientStats(
    outreachIds: number[],
  ): Promise<Map<number, { count: number; firstWrittenAt: Date | null }>> {
    const grouped = await this.client.outreachTextRecipient.groupBy({
      by: ['outreachId'],
      where: { outreachId: { in: outreachIds } },
      _count: { _all: true },
      _min: { createdAt: true },
    })
    return new Map(
      grouped.map((group) => [
        group.outreachId,
        {
          count: group._count._all,
          firstWrittenAt: group._min.createdAt ?? null,
        },
      ]),
    )
  }

  /** The most recent ingest for this send, or null if none has landed. */
  private async resultsReceivedAt(outreachId: number): Promise<Date | null> {
    const latest = await this.client.pollIndividualMessage.aggregate({
      where: {
        outreachId,
        sender: PollIndividualMessageSender.CONSTITUENT,
      },
      _max: { createdAt: true },
    })
    return latest._max.createdAt ?? null
  }

  private toAwaitingItem(
    send: SendRow,
    stats: { count: number; firstWrittenAt: Date | null } | undefined,
  ): OutreachAwaitingResultsItem | null {
    // Win rows scope by campaign, Serve rows by organization; the contract
    // carries one slug and this layer serves both surfaces.
    const organizationSlug =
      send.organizationSlug ?? send.campaign?.organizationSlug ?? null
    if (!organizationSlug) {
      this.logger.warn(
        { outreachId: send.id },
        '[Outreach Results] send has no organization scope; omitting from the results queue',
      )
      return null
    }
    const sentAt = stats?.firstWrittenAt ?? null
    return {
      kind: 'sms',
      // Stringified because a poll's id is a uuid and the inbox carries
      // both. `kind` is what tells a reader which table to look in.
      id: String(send.id),
      name: send.name,
      organizationSlug,
      outreachType: send.outreachType,
      recipientCount: stats?.count ?? 0,
      sentAt,
      expectedBy: this.expectedBy(send, sentAt),
    }
  }

  private expectedBy(send: SendRow, sentAt: Date | null): Date | null {
    // The day the send went out (else was scheduled for) is what fulfilment
    // works from. A Serve row carries `sentOn` or `scheduledLocalDate`; a
    // Win row carries only `date`; the handoff timestamp is the last resort.
    const day = send.sentOn ?? send.scheduledLocalDate
    const scheduled = day ? parseISO(day) : (send.date ?? sentAt)
    if (!scheduled || Number.isNaN(scheduled.getTime())) return null
    return addBusinessDays(scheduled, RESULTS_EXPECTED_BUSINESS_DAYS)
  }

  private logIngest(
    outreachId: number,
    input: OutreachResultsUploadRequest,
    skipped: SkippedResultsRow[],
    committed: boolean,
  ) {
    this.logger.info(
      {
        outreachId,
        fileName: input.fileName,
        // The request's free-text label ("gp-admin upload by <email>"): who
        // returned this file, for a send whose results nobody could
        // otherwise trace back. The ingest takes a producer name, not a
        // person, so this is where the person is recorded.
        sourceLabel: input.sourceLabel,
        dryRun: input.dryRun,
        committed,
        skippedRows: skipped.length,
        // Bounded: enough to point at the spreadsheet rows to fix, not the
        // whole file back in the log.
        firstSkipped: skipped.slice(0, 10),
      },
      committed
        ? '[Outreach Results] staff upload committed'
        : '[Outreach Results] staff upload dry run',
    )
  }
}
