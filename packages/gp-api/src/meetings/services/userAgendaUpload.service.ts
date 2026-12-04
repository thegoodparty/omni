import { randomUUID } from 'node:crypto'
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common'
import {
  AgentRunStatus,
  ElectedOffice,
  ExperimentRunStatus,
  UserAgendaSource,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { runsOnGpApi } from '@/agents/agents.registry'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'
import {
  USER_AGENDA_MAX_BYTES,
  UserAgendaFinalizeRequest,
  UserAgendaPresignRequest,
} from '../schemas/userAgendaUpload.schema'
import { MeetingBriefingsService } from './meetingBriefings.service'

const PRESIGN_PUT_EXPIRES_IN = 60 * 15 // 15 min — upload itself

// Canonical workspace path the agent reads. The PMF Engine's runner pre-fetches
// each authorized input file under /workspace/input/<dest>; instruction.md tells
// the agent to read from that path. Hardcoded because meeting_briefing has
// exactly one user-supplied input (the agenda). gp-api's engine takes no such
// envelope — its run reads the object through this row.
const AGENDA_WORKSPACE_DEST = 'agenda.pdf'

// The briefing agent's name on either engine, which is what a row's run link
// has to be resolved against.
const BRIEFING_AGENT = 'meeting_briefing'

export type UserAgendaStatus =
  | 'processing'
  | 'failed'
  | 'rejected'
  | 'completed'
  | 'unknown'

export type UserAgendaRowStatus = {
  status: UserAgendaStatus
  /** Set only when status is 'rejected': the machine reason gp-api recorded. */
  reason: string | null
}

@Injectable()
export class UserAgendaUploadService extends createPrismaBase(
  MODELS.UserAgendaUpload,
) {
  constructor(
    private readonly s3: S3Service,
    private readonly meetings: MeetingBriefingsService,
  ) {
    super()
  }

  private get bucket(): string {
    const bucket = process.env.AGENT_RUN_INPUTS_BUCKET
    if (!bucket) {
      throw new InternalServerErrorException(
        'AGENT_RUN_INPUTS_BUCKET is not configured',
      )
    }
    return bucket
  }

  private buildUploadKey(
    electedOfficeId: string,
    meetingDate: string,
    uploadId: string,
  ): string {
    return `agendas/${electedOfficeId}/${meetingDate}/${uploadId}.pdf`
  }

  /**
   * Returns a presigned PUT URL for the browser to upload directly to S3.
   * The row is created on finalize, not here — an abandoned presign leaves
   * no DB row (only an orphan S3 object, which lifecycle cleans up).
   */
  async createUploadPresign(
    electedOffice: ElectedOffice,
    meetingDate: string,
    input: UserAgendaPresignRequest,
  ): Promise<{
    uploadId: string
    uploadKey: string
    uploadUrl: string
    expiresAt: string
  }> {
    // Defense in depth — Zod already caps byteSize, but keep the runtime
    // assertion in case the schema relaxes.
    if (input.byteSize > USER_AGENDA_MAX_BYTES) {
      throw new BadRequestException('file_too_large')
    }

    const uploadId = randomUUID()
    const uploadKey = this.buildUploadKey(
      electedOffice.id,
      meetingDate,
      uploadId,
    )

    const uploadUrl = await this.s3.getSignedUrlForUpload(
      this.bucket,
      uploadKey,
      {
        expiresIn: PRESIGN_PUT_EXPIRES_IN,
        contentType: input.contentType,
      },
    )

    return {
      uploadId,
      uploadKey,
      uploadUrl,
      expiresAt: new Date(
        Date.now() + PRESIGN_PUT_EXPIRES_IN * 1000,
      ).toISOString(),
    }
  }

  /**
   * Persists the upload metadata (URL paste or completed S3 upload) and
   * dispatches a fresh briefing run. The dispatch carries either
   * `agendaPacketUrl` (URL paste; agent fetches the user's own URL via the
   * broker proxy) or `_input_files` envelope refs (UPLOAD; the PMF Engine's
   * runner pre-fetches via broker /inputs/read and writes to
   * /workspace/input/ before the agent boots). The previous run's
   * MeetingBriefing row (if any) is left in place and gets overwritten by the
   * existing upsert path when the new run completes.
   *
   * Idempotent on (electedOfficeId, meetingDate) — re-finalizing replaces
   * the prior upload row and dispatches a new run.
   *
   * On gp-api's engine the row and the run commit in one transaction and
   * `agentRunId` is what names it: the run's own tooling reads this row by that
   * id, so a run that exists without it would read no document at all.
   *
   * NOTE: the URL-paste path does not HEAD-check the user-supplied URL.
   * SSRF defense lives at the broker — the broker is the actual fetcher
   * at agent-run time and runs in an egress-restricted network. Doing the
   * pre-flight check at gp-api duplicated that defense in a less-secure
   * network position. Bad URLs surface as a FAILED agent run, which
   * `getStatusForMeetings` reports as `status='failed'` so the user can
   * retry by re-uploading.
   */
  async finalizeAndDispatch(
    electedOffice: ElectedOffice,
    userId: number,
    meetingDate: string,
    input: UserAgendaFinalizeRequest,
  ): Promise<{ experimentRunId: string }> {
    const meetingDateUtc = parseIsoDateAsUTC(meetingDate)

    let source: UserAgendaSource
    let sourceUrl: string | null = null
    let uploadBucket: string | null = null
    let uploadKey: string | null = null
    let contentType: string | null = null
    let byteSize: number | null = null

    if (input.source === 'URL') {
      // No HEAD pre-flight — see method docstring. contentType/byteSize stay
      // null for URL source; we don't know them without fetching, and we
      // intentionally don't fetch.
      source = UserAgendaSource.URL
      sourceUrl = input.sourceUrl
    } else {
      // UPLOAD — reconstruct the key server-side from trusted parts. Never
      // accept a client-supplied key: doing so would let one office claim
      // another office's S3 object (IDOR). The uploadId is the only piece
      // the client controls, and it's a UUID the server minted at presign.
      const reconstructedKey = this.buildUploadKey(
        electedOffice.id,
        meetingDate,
        input.uploadId,
      )
      // HEAD the object to verify existence AND validate its actual size
      // against the 75 MB cap. The Zod schema at presign time enforces a
      // byteSize cap on the REQUESTED size, but presigned PUTs don't
      // intrinsically restrict the uploaded body to the requested size — a
      // malformed client could upload a 500 MB file using a presign issued
      // for 1 MB. Re-checking ContentLength here closes that gap before
      // we hand the object off to the agent.
      const head = await this.s3.headObject(this.bucket, reconstructedKey)
      if (!head) {
        throw new BadRequestException('upload_not_received')
      }
      if (
        head.contentLength !== null &&
        head.contentLength > USER_AGENDA_MAX_BYTES
      ) {
        throw new BadRequestException({
          error: 'upload_too_large',
          message:
            `Uploaded file exceeds ${USER_AGENDA_MAX_BYTES}-byte cap ` +
            `(actual size=${head.contentLength})`,
        })
      }
      source = UserAgendaSource.UPLOAD
      uploadBucket = this.bucket
      uploadKey = reconstructedKey
      contentType = 'application/pdf'
      byteSize = head.contentLength
    }

    // Minted once per finalize and written on the row, so a run can name the
    // submission it read rather than the slot it read it into. The row is
    // upserted on (office, date), so without this a re-submission would be
    // indistinguishable from the previous one to a run still in flight.
    const submissionId = randomUUID()

    if (!runsOnGpApi(BRIEFING_AGENT)) {
      // Persist the upload row BEFORE dispatching the run. If we dispatched
      // first and then the upsert threw, the run would be live with no
      // tracking row — invisible to GET /meetings and impossible to clean up
      // on re-finalize. Upsert with a null run-id, dispatch, then patch the
      // run-id back in.
      const upload = await this.client.userAgendaUpload.upsert({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: electedOffice.id,
            meetingDate: meetingDateUtc,
          },
        },
        create: {
          electedOfficeId: electedOffice.id,
          meetingDate: meetingDateUtc,
          source,
          sourceUrl,
          uploadBucket,
          uploadKey,
          contentType,
          byteSize,
          uploadedByUserId: userId,
          submissionId,
        },
        update: this.freshSubmissionFields({
          submissionId,
          source,
          sourceUrl,
          uploadBucket,
          uploadKey,
          contentType,
          byteSize,
          userId,
        }),
        select: { id: true },
      })

      const { runId } = await this.meetings.dispatchBriefingWithUserAgenda({
        electedOfficeId: electedOffice.id,
        meetingDate,
        ...(source === UserAgendaSource.URL && sourceUrl
          ? { agendaPacketUrl: sourceUrl }
          : {}),
        ...(source === UserAgendaSource.UPLOAD && uploadBucket && uploadKey
          ? {
              inputFiles: [
                {
                  bucket: uploadBucket,
                  key: uploadKey,
                  dest: AGENDA_WORKSPACE_DEST,
                },
              ],
            }
          : {}),
      })

      // Conditional update: only set our runId if the row's experimentRunId
      // is still null. A concurrent finalize call (same office + date) would
      // have raced past us — its upsert ran AFTER ours, then it dispatched
      // and patched the row first. In that case our run is orphan-but-bounded:
      // it'll run to completion, FAILED, or AWAITING_RESUME timeout as normal,
      // but won't be tracked by an upload row. We can't kill it from here
      // (the agent's already in flight); log the orphan for observability
      // and return the row's winning runId so the caller polls the right run.
      const claim = await this.client.userAgendaUpload.updateMany({
        where: { id: upload.id, experimentRunId: null },
        data: { experimentRunId: runId },
      })
      if (claim.count === 0) {
        const winner = await this.client.userAgendaUpload.findUnique({
          where: { id: upload.id },
          select: { experimentRunId: true },
        })
        this.logger.warn(
          {
            orphanedRunId: runId,
            winningRunId: winner?.experimentRunId,
            uploadId: upload.id,
            electedOfficeId: electedOffice.id,
            meetingDate,
          },
          'agenda finalize lost concurrency race; orphan run dispatched',
        )
        if (winner?.experimentRunId) {
          return { experimentRunId: winner.experimentRunId }
        }
      }

      return { experimentRunId: runId }
    }

    // gp-api's engine: the row and the run are one write. The dispatch input is
    // resolved first, because resolving it reads the election database, and
    // Prisma's interactive transactions have a five-second budget.
    const prepared = await this.meetings.prepareUserAgendaBriefing({
      electedOfficeId: electedOffice.id,
      meetingDate,
      submissionId,
      ...(source === UserAgendaSource.URL && sourceUrl
        ? { agendaPacketUrl: sourceUrl }
        : {}),
    })
    if (!prepared) {
      throw new BadGatewayException(
        'dispatch queue not configured; briefing run was not enqueued',
      )
    }

    const runId = await this.client.$transaction(async (tx) => {
      const claimed = await tx.userAgendaUpload.upsert({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: electedOffice.id,
            meetingDate: meetingDateUtc,
          },
        },
        create: {
          electedOfficeId: electedOffice.id,
          meetingDate: meetingDateUtc,
          source,
          sourceUrl,
          uploadBucket,
          uploadKey,
          contentType,
          byteSize,
          uploadedByUserId: userId,
          submissionId,
        },
        update: this.freshSubmissionFields({
          submissionId,
          source,
          sourceUrl,
          uploadBucket,
          uploadKey,
          contentType,
          byteSize,
          userId,
        }),
        select: { id: true },
      })
      // The job insert rides this transaction too, so the run becomes workable
      // only once the row that names it is committed.
      const run = await this.meetings.startPreparedUserAgendaBriefing(
        prepared,
        tx,
      )
      await tx.userAgendaUpload.update({
        where: { id: claimed.id },
        data: { agentRunId: run.runId },
      })
      return run.runId
    })

    return { experimentRunId: runId }
  }

  // A fresh submission's fields, and the previous run's claims cleared with
  // them.
  //
  // Both provenance columns go, not just this engine's: the row's document has
  // been replaced, so the row must stop naming a run that read the old one. The
  // refusal it carried goes too — the row is new work now, not a rejected one.
  // The submission id is replaced rather than cleared, because it is what the
  // new run names.
  private freshSubmissionFields(args: {
    submissionId: string
    source: UserAgendaSource
    sourceUrl: string | null
    uploadBucket: string | null
    uploadKey: string | null
    contentType: string | null
    byteSize: number | null
    userId: number
  }) {
    return {
      submissionId: args.submissionId,
      source: args.source,
      sourceUrl: args.sourceUrl,
      uploadBucket: args.uploadBucket,
      uploadKey: args.uploadKey,
      contentType: args.contentType,
      byteSize: args.byteSize,
      uploadedByUserId: args.userId,
      experimentRunId: null,
      agentRunId: null,
      refusalReason: null,
    }
  }

  /**
   * Surfaces a row-status string for GET /meetings consumers. Returns the
   * map keyed by meeting date (YYYY-MM-DD) for every upload row in the window
   * — including upload rows for meeting dates the caller didn't pre-list
   * (off-list dates the user uploaded an agenda for despite there being no
   * scheduled meeting / briefing row yet).
   */
  async getStatusForMeetings(
    electedOfficeId: string,
    window: { from: Date; to: Date },
  ): Promise<Map<string, UserAgendaRowStatus>> {
    const rows = await this.client.userAgendaUpload.findMany({
      where: {
        electedOfficeId,
        meetingDate: { gte: window.from, lte: window.to },
      },
      select: {
        meetingDate: true,
        experimentRunId: true,
        agentRunId: true,
        submissionId: true,
        refusalReason: true,
        experimentRun: { select: { status: true } },
        agentRun: { select: { status: true, organizationSlug: true } },
      },
    })
    const out = new Map<string, UserAgendaRowStatus>()
    const set = (
      date: string,
      status: UserAgendaStatus,
      reason: string | null = null,
    ) => out.set(date, { status, reason })
    for (const row of rows) {
      const date = row.meetingDate.toISOString().slice(0, 10)
      // The row names the run that read it, on whichever engine ran it, so the
      // status is that run's whichever engine is switched on.
      let runStatus =
        row.agentRunId !== null
          ? row.agentRun?.status
          : row.experimentRun?.status
      if (row.agentRun?.status === AgentRunStatus.superseded) {
        const successor = row.submissionId
          ? await this.client.agentRun.findFirst({
              where: {
                agentName: BRIEFING_AGENT,
                organizationSlug: row.agentRun.organizationSlug,
                input: { path: ['submissionId'], equals: row.submissionId },
                status: { not: AgentRunStatus.superseded },
              },
              orderBy: { createdAt: 'desc' },
              select: { status: true },
            })
          : null
        runStatus = successor?.status ?? AgentRunStatus.failed
      }
      if (
        runStatus === AgentRunStatus.running ||
        runStatus === AgentRunStatus.queued ||
        runStatus === ExperimentRunStatus.RUNNING ||
        runStatus === ExperimentRunStatus.AWAITING_RESUME
      ) {
        set(date, 'processing')
      } else if (
        runStatus === AgentRunStatus.failed ||
        runStatus === ExperimentRunStatus.FAILED
      ) {
        set(date, 'failed')
      } else if (
        (runStatus === AgentRunStatus.completed ||
          runStatus === ExperimentRunStatus.COMPLETED) &&
        row.refusalReason
      ) {
        // The run finished but gp-api declined to publish its artifact (for
        // example the pasted packet was for another meeting). The official
        // sees why and can submit again.
        set(date, 'rejected', row.refusalReason)
      } else if (
        runStatus === AgentRunStatus.completed ||
        runStatus === ExperimentRunStatus.COMPLETED
      ) {
        set(date, 'completed')
      } else if (row.experimentRunId === null && row.agentRunId === null) {
        // Upload row exists with no run linked: dispatch failed (or is racing
        // mid-finalize). From the user's POV the upload didn't kick off a
        // briefing, so surface as `failed` rather than `unknown` — the modal
        // re-opens for a retry. The brief window between row upsert and run
        // linkage during a successful finalize is short; users seeing a
        // momentary `failed` that flips to `processing` on next refresh is
        // acceptable.
        set(date, 'failed')
      } else {
        set(date, 'unknown')
      }
    }
    return out
  }
}
