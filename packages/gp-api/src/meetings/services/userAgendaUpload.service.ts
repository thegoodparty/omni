import { randomUUID } from 'node:crypto'
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common'
import {
  AgentRunStatus,
  ElectedOffice,
  ExperimentRunStatus,
  type Prisma,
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
import {
  briefingSlotLockKey,
  MeetingBriefingsService,
} from './meetingBriefings.service'

const PRESIGN_PUT_EXPIRES_IN = 60 * 15 // 15 min — upload itself

// Canonical workspace path the agent reads. The runner pre-fetches each
// authorized input file under /workspace/input/<dest>; instruction.md tells
// the agent to read from that path. Hardcoded because meeting_briefing has
// exactly one user-supplied input (the agenda).
const AGENDA_WORKSPACE_DEST = 'agenda.pdf'

// The agent name / experiment id one string addresses on either engine.
const MEETING_BRIEFING_EXPERIMENT = 'meeting_briefing'

// A run id together with the column that named it. The column is the engine:
// it is the only thing that says which table the id lives in, which matters
// during a rollout or rollback when a slot can hold the other engine's run.
type RunPointer = { agentRunId: string } | { experimentRunId: string }

const displacedPointers = (
  row: {
    agentRunId: string | null
    experimentRunId: string | null
  } | null,
): RunPointer[] => [
  ...(row?.agentRunId ? [{ agentRunId: row.agentRunId }] : []),
  ...(row?.experimentRunId ? [{ experimentRunId: row.experimentRunId }] : []),
]

const pointerId = (pointer: RunPointer): string =>
  'agentRunId' in pointer ? pointer.agentRunId : pointer.experimentRunId

// One vocabulary for two engines' run statuses, as the meetings list reads it.
// `superseded` and a run still queued both read as in flight: neither is an
// outcome the official can act on.
type RowRunStatus = 'running' | 'completed' | 'failed' | null

const rowRunStatuses = (
  experimentStatus: string | undefined,
  agentStatus: string | undefined,
): RowRunStatus => {
  if (agentStatus !== undefined) {
    if (agentStatus === 'completed') return 'completed'
    if (agentStatus === 'failed' || agentStatus === 'superseded')
      return 'failed'
    return 'running'
  }
  if (experimentStatus !== undefined) {
    if (experimentStatus === 'COMPLETED') return 'completed'
    if (experimentStatus === 'FAILED') return 'failed'
    return 'running'
  }
  return null
}

const runStatusOf = (row: {
  experimentRun: { status: string } | null
  agentRun: { status: string } | null
}): RowRunStatus =>
  row.agentRun !== null
    ? rowRunStatuses(undefined, row.agentRun.status)
    : rowRunStatuses(row.experimentRun?.status, undefined)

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
   * broker proxy) or `_input_files` envelope refs (UPLOAD; the runner
   * pre-fetches via broker /inputs/read and writes to /workspace/input/
   * before the agent boots). The previous run's MeetingBriefing row (if any)
   * is left in place and gets overwritten by the existing upsert path when
   * the new run completes.
   *
   * Idempotent on (electedOfficeId, meetingDate) — re-finalizing replaces
   * the prior upload row and dispatches a new run.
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

    // One submission per finalize call, minted here and never reused. It is
    // what a run is bound to: the row below is upserted on (office, date), so a
    // later submission for the same slot rewrites it, and this is the only
    // identity that still distinguishes the two.
    const submissionId = randomUUID()

    // The row and the run commit together, when the engine lets them.
    //
    // Writing the row and then dispatching leaves a window in which the row
    // says "no run" while a run reads the document — or, worse, in which the
    // row has been rewritten by a newer submission and the older run is still
    // live with nothing of its own left to match on. The window is short and
    // the engine makes it real, so on gp-api's engine the run is created and
    // enqueued through the same transaction (`runInTransaction` inserts the job
    // through it too), and the binding is asserted there rather than raced
    // afterwards.
    const binding = {
      source,
      sourceUrl,
      uploadBucket,
      uploadKey,
      contentType,
      byteSize,
      uploadedByUserId: userId,
      submissionId,
      refusalReason: null,
    }

    if (!runsOnGpApi(MEETING_BRIEFING_EXPERIMENT)) {
      // The PMF Engine dispatches outside any transaction gp-api owns, so the
      // row still goes first and the claim still follows the dispatch. The
      // submission id makes the claim exact: it matches the row only while
      // that row still stands for THIS submission.
      //
      // The displaced runs are captured and retired here too. Leaving that to
      // the gp-api branch alone would strand a slot whose previous run came
      // from the other engine — the exact case a rollback creates.
      const displaced = await this.client.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: electedOffice.id,
            meetingDate: meetingDateUtc,
          },
        },
        select: { agentRunId: true, experimentRunId: true },
      })
      const row = await this.client.userAgendaUpload.upsert({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: electedOffice.id,
            meetingDate: meetingDateUtc,
          },
        },
        create: {
          electedOfficeId: electedOffice.id,
          meetingDate: meetingDateUtc,
          ...binding,
          experimentRunId: null,
          agentRunId: null,
        },
        update: {
          ...binding,
          experimentRunId: null,
          agentRunId: null,
        },
        select: { id: true },
      })
      const { runId } = await this.meetings.dispatchBriefingWithUserAgenda({
        electedOfficeId: electedOffice.id,
        meetingDate,
        ...this.dispatchInput(source, sourceUrl, uploadBucket, uploadKey),
      })
      const claimed = await this.claimSlot(row.id, submissionId, {
        experimentRunId: runId,
      })
      if (!claimed) {
        await this.markSupersededRun({ experimentRunId: runId })
        const winner = await this.winningRunForSlot(row.id)
        if (winner !== null) return { experimentRunId: winner }
      }
      for (const pointer of displacedPointers(displaced)) {
        if (pointerId(pointer) === runId) continue
        await this.markSupersededRun(pointer)
      }
      return { experimentRunId: runId }
    }

    // Resolved first, outside the transaction: the elected office, the serve
    // context (a query against the separate election database), the test-user
    // check and the location hint are all reads, and none of them may hold the
    // slot lock. Only the writes below go inside it.
    const resolved = await this.meetings.resolveUserAgendaDispatch({
      electedOfficeId: electedOffice.id,
      meetingDate,
      submissionId,
      ...(source === UserAgendaSource.URL && sourceUrl
        ? { agendaPacketUrl: sourceUrl }
        : {}),
    })

    const dispatched = await this.client.$transaction(async (tx) => {
      // Serialize concurrent finalizes on the slot itself. Without this each
      // transaction upserts the same row, mints its own submission and claims
      // it, so both succeed and only commit order decides the winner — which
      // leaves the loser's run alive and unmarked. The advisory lock is keyed
      // on (office, date), so it orders exactly the finalizes that contend and
      // nothing else. Taken before the upsert, because the row may not exist.
      // The same key publication takes, so an upload and a completing run for
      // one slot serialize against each other. Both take it first, before
      // touching any row, which is what keeps the two lock orders identical.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${briefingSlotLockKey(electedOffice.id, meetingDate)}))`

      // Whoever held the slot before this submission is displaced by it. The
      // row is about to be rewritten, so its run would otherwise be left live
      // with nothing pointing at it — and, on this engine, with no way to tell
      // it apart from an automatic run. Retiring it here, in the transaction
      // that takes the slot, is what makes "one submission owns a slot" true
      // rather than merely likely.
      const displaced = await tx.userAgendaUpload.findUnique({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: electedOffice.id,
            meetingDate: meetingDateUtc,
          },
        },
        select: { agentRunId: true, experimentRunId: true },
      })
      const displacedRunPointers = displacedPointers(displaced ?? null)

      const row = await tx.userAgendaUpload.upsert({
        where: {
          electedOfficeId_meetingDate: {
            electedOfficeId: electedOffice.id,
            meetingDate: meetingDateUtc,
          },
        },
        create: {
          electedOfficeId: electedOffice.id,
          meetingDate: meetingDateUtc,
          ...binding,
          experimentRunId: null,
          agentRunId: null,
        },
        update: {
          ...binding,
          experimentRunId: null,
          agentRunId: null,
        },
        select: { id: true },
      })

      const { runId } = await this.meetings.startResolvedUserAgendaRun(
        resolved.input,
        tx,
      )

      // With the slot lock held, this is the row this call just wrote under the
      // submission id it minted, so the claim is exact: a concurrent finalize
      // is waiting on the lock, not interleaving. The condition is still
      // stated, because a caller that is not the lock holder must not reach
      // here and take a slot someone else wrote.
      const claimed = await tx.userAgendaUpload.updateMany({
        where: { id: row.id, submissionId },
        data: { ...binding, agentRunId: runId },
      })
      if (claimed.count === 0) return { lost: true as const, runId }

      for (const pointer of displacedRunPointers) {
        if (pointerId(pointer) === runId) continue
        await this.markSupersededRun(pointer, tx)
      }
      return { lost: false as const, runId }
    })

    if (!dispatched.lost) {
      // The transaction's own claim cannot see a concurrent one: each writes
      // the row it just upserted under the submission id it just minted, so
      // both can succeed and whichever commits last is the slot. The loser's
      // run is therefore only discoverable by reading the row after commit,
      // which is the authoritative ordering: the last committer owns the slot
      // and every other run for it must be stopped.
      const settled = await this.client.userAgendaUpload.findFirst({
        where: {
          electedOfficeId: electedOffice.id,
          meetingDate: meetingDateUtc,
        },
        select: { agentRunId: true, experimentRunId: true },
      })
      const occupant = settled?.agentRunId ?? settled?.experimentRunId ?? null
      if (occupant !== null && occupant !== dispatched.runId) {
        await this.markSupersededRun({ agentRunId: dispatched.runId })
        this.logger.warn(
          {
            supersededRunId: dispatched.runId,
            submissionId,
            occupant,
            electedOfficeId: electedOffice.id,
            meetingDate,
          },
          'agenda finalize lost the post-commit race; run marked superseded',
        )
        return { experimentRunId: occupant }
      }
      return { experimentRunId: dispatched.runId }
    }

    // Losing is not benign. This run was dispatched reading the document this
    // call submitted, and the row now stands for another submission, so the
    // run has to be stopped rather than left to publish a briefing the
    // official replaced.
    await this.markSupersededRun({ agentRunId: dispatched.runId })
    this.logger.warn(
      {
        orphanedRunId: dispatched.runId,
        submissionId,
        electedOfficeId: electedOffice.id,
        meetingDate,
      },
      'agenda finalize lost concurrency race; run marked superseded',
    )
    const winner = await this.winningRunForSlot(
      await this.slotRowId(electedOffice.id, meetingDateUtc),
    )
    return { experimentRunId: winner ?? dispatched.runId }
  }

  // The run input a user-supplied agenda dispatches with, on either engine.
  private dispatchInput(
    source: UserAgendaSource,
    sourceUrl: string | null,
    uploadBucket: string | null,
    uploadKey: string | null,
  ): {
    agendaPacketUrl?: string
    inputFiles?: Array<{ bucket: string; key: string; dest: string }>
  } {
    if (source === UserAgendaSource.URL && sourceUrl) {
      return { agendaPacketUrl: sourceUrl }
    }
    if (source === UserAgendaSource.UPLOAD && uploadBucket && uploadKey) {
      return {
        inputFiles: [
          { bucket: uploadBucket, key: uploadKey, dest: AGENDA_WORKSPACE_DEST },
        ],
      }
    }
    return {}
  }

  // Claim the slot for one run, but only while the row still stands for the
  // submission that dispatched it.
  private async claimSlot(
    rowId: string,
    submissionId: string,
    claimedBy: { experimentRunId?: string; agentRunId?: string },
  ): Promise<boolean> {
    const { count } = await this.client.userAgendaUpload.updateMany({
      where: {
        id: rowId,
        submissionId,
        experimentRunId: null,
        agentRunId: null,
      },
      data: claimedBy,
    })
    return count > 0
  }

  private async slotRowId(
    electedOfficeId: string,
    meetingDate: Date,
  ): Promise<string | null> {
    const row = await this.client.userAgendaUpload.findUnique({
      where: {
        electedOfficeId_meetingDate: { electedOfficeId, meetingDate },
      },
      select: { id: true },
    })
    return row?.id ?? null
  }

  private async winningRunForSlot(
    rowId: string | null,
  ): Promise<string | null> {
    if (rowId === null) return null
    const row = await this.client.userAgendaUpload.findUnique({
      where: { id: rowId },
      select: { experimentRunId: true, agentRunId: true },
    })
    return row?.experimentRunId ?? row?.agentRunId ?? null
  }

  // A run that lost the race for its upload row is marked `superseded`, which
  // is the one terminal state meaning "a successor owns this slot". It is the
  // same status the engine uses when a run's shape changes under a retry, so
  // no reader has to learn a second meaning, and the job stops instead of
  // finishing a run whose artifact must not be published.
  // Retire one run, on the table its id came from.
  //
  // The column that named the run is the only thing that says which engine
  // recorded it. Choosing from the current switch is wrong in exactly the
  // window this exists for: during a dual-engine rollout or a rollback a slot
  // can hold a run from the other engine, and `updateMany` against the wrong
  // table matches zero rows and returns without error — so the replaced run
  // stays live and can publish over the document the official just supplied.
  private async markSupersededRun(
    pointer: RunPointer,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.client
    if ('agentRunId' in pointer) {
      await client.agentRun.updateMany({
        where: { id: pointer.agentRunId },
        data: { status: AgentRunStatus.superseded },
      })
      return
    }
    await client.experimentRun.updateMany({
      where: { runId: pointer.experimentRunId },
      data: { status: ExperimentRunStatus.SUPERSEDED },
    })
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
        refusalReason: true,
        experimentRun: { select: { status: true } },
        agentRun: { select: { status: true } },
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
      // Either engine's run answers for this row. Both vocabularies are read
      // here rather than one being mapped onto the other, because gp-api's
      // statuses are lowercase and the PMF Engine's are not.
      const runStatus = runStatusOf(row)
      if (runStatus === 'running') {
        set(date, 'processing')
      } else if (runStatus === 'failed') {
        set(date, 'failed')
      } else if (runStatus === 'completed' && row.refusalReason) {
        // The run finished but gp-api declined to publish its artifact (for
        // example the pasted packet was for another meeting). The official
        // sees why and can submit again.
        set(date, 'rejected', row.refusalReason)
      } else if (runStatus === 'completed') {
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
