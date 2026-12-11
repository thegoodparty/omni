import {
  BadGatewayException,
  BadRequestException,
  Injectable,
} from '@nestjs/common'
import { isAxiosError } from 'axios'
import { addDays, format, formatISO, parseISO } from 'date-fns'
import { Headers } from 'http-constants-ts'
import { Readable } from 'stream'
import { PinoLogger } from 'nestjs-pino'
import { P2P_SCRIPT_MAX_LENGTH } from '@goodparty_org/contracts'
import {
  P2P_ERROR_MESSAGES,
  P2P_JOB_DEFAULTS,
  P2P_JOB_READ_TIMEOUT_MS,
  P2P_REPLY_SCHEDULE_ID,
  P2P_REPLY_WINDOW_DAYS,
} from '../constants/p2pJob.constants'
import { PeerlyBaseConfig } from '../config/peerlyBaseConfig'
import { peerlyTestSendRejectionMessage } from '../utils/peerlyTestSendRejection.util'
import { PeerlyErrorHandlingService } from './peerlyErrorHandling.service'
import { PeerlyHttpService } from './peerlyHttp.service'
import { PeerlyMediaService } from './peerlyMedia.service'
import { PeerlyScheduleService } from './peerlySchedule.service'
import {
  CreateJobResponseDto,
  CreateTestJobResponseDto,
  GetJobResponseDto,
  JobDetailedStatsResponseDto,
} from '../schemas/peerlyP2pSms.schema'
import { CreateJobParams, PeerlyJob } from '../peerly.types'
import {
  SEND_WINDOW_END,
  resolveSendWindowStart,
} from '../utils/sendWindowStart.util'
import { DateFormats } from '@/shared/util/date.util'
import { resolveSendWindowTimeZone } from '@/shared/util/sendWindowTimeZone.util'

// The schedule name is the only place Peerly echoes a job's window back to
// us (GET job returns schedule_details.schedule_name, not the hours), so
// the day + start + zone ride in the name and `realignSchedule` reads them
// back to decide whether a job created before the window was honored (or
// before it was read in the candidate's zone — a LOCAL-era name carries no
// zone) needs a fresh schedule at approve.
const scheduleWindowMarker = (
  date: string,
  startTime: string,
  timeZone: string,
) => ` - ${date} ${startTime} ${timeZone} - `
const buildScheduleName = (
  campaignId: number,
  date: string,
  startTime: string,
  timeZone: string,
) => {
  const marker = scheduleWindowMarker(date, startTime, timeZone)
  return `GP P2P - Campaign ${campaignId}${marker}${formatISO(new Date())}`
}

// Peerly's end_date is the reply window, not the send window: the candidate
// can read and answer replies until it passes. Peerly keeps it independent of
// the canvasser schedule, so a long window does not change the send day.
// Parsed and formatted in the same local zone, so the result is a calendar
// day whatever the server's zone or DST.
const replyWindowEndDate = (sendDate: string): string =>
  format(
    addDays(parseISO(sendDate), P2P_REPLY_WINDOW_DAYS - 1),
    DateFormats.isoDate,
  )

export interface JobSendWindow {
  campaignId: number
  date: string
  startTime: string
  // The row's didState; the window's hours are read in this state's zone
  // (sendWindowTimeZone.util) so a job sends in one wave, not one per
  // contact zone.
  state?: string | null
}

interface CreateP2pJobParams {
  campaignId: number
  listId: number
  imageInfo: {
    fileStream: Readable | Buffer
    fileName: string
    mimeType: string
    fileSize?: number
    title?: string
  }
  scriptText: string
  identityId: string
  name?: string
  didState?: string
  didNpaSubset?: string[]
  scheduledDate?: string
  // The candidate's chosen "HH:mm" window open (Outreach.scheduledLocalTime).
  scheduledStartTime?: string
  // Peerly agents assigned to answer the job's replies (the candidate).
  agentIds?: string[]
}

interface UpdateP2pJobParams {
  jobId: string
  campaignId: number
  imageInfo: CreateP2pJobParams['imageInfo']
  scriptText: string
  identityId: string
  name?: string
  // Set only when the send date changed: Peerly has no schedule-update
  // endpoint, so a reschedule mints a fresh schedule and repoints the job's
  // schedule_id + start/end dates at it. Omitted, the job keeps its schedule.
  rescheduleDate?: string
  rescheduleStartTime?: string
  didState?: string
}

@Injectable()
export class PeerlyP2pJobService extends PeerlyBaseConfig {
  constructor(
    protected readonly logger: PinoLogger,
    private readonly peerlyMediaService: PeerlyMediaService,
    private readonly peerlyScheduleService: PeerlyScheduleService,
    private readonly peerlyHttpService: PeerlyHttpService,
    private readonly peerlyErrorHandling: PeerlyErrorHandlingService,
  ) {
    super(logger)
  }

  async createPeerlyP2pJob({
    campaignId,
    listId,
    imageInfo,
    scriptText,
    identityId,
    name = P2P_JOB_DEFAULTS.CAMPAIGN_NAME,
    didState = P2P_JOB_DEFAULTS.DID_STATE,
    didNpaSubset = [],
    scheduledDate,
    scheduledStartTime,
    agentIds = [],
  }: CreateP2pJobParams): Promise<string> {
    // Peerly returns a 400 for oversized MMS template text; reject before
    // creating media and a schedule that would be orphaned by that failure.
    if (scriptText.length > P2P_SCRIPT_MAX_LENGTH) {
      throw new BadRequestException(P2P_ERROR_MESSAGES.SCRIPT_TOO_LONG)
    }

    let jobId: string | undefined
    let scheduleId: number | undefined

    try {
      this.logger.info('Creating media for P2P job')
      const mediaId = await this.peerlyMediaService.createMedia({
        identityId,
        fileStream: imageInfo.fileStream,
        fileName: imageInfo.fileName,
        mimeType: imageInfo.mimeType,
        fileSize: imageInfo.fileSize,
        title: imageInfo.title,
      })
      this.logger.info(`Media created with ID: ${mediaId}`)

      // extract date portion directly from ISO string to preserve the user's intended date
      const dateOnly = scheduledDate?.slice(0, 10)

      const targetDate = dateOnly || 'no-date'
      const startTime = resolveSendWindowStart(scheduledStartTime)
      const timeZone = resolveSendWindowTimeZone(didState)
      scheduleId = await this.peerlyScheduleService.createSchedule(
        buildScheduleName(campaignId, targetDate, startTime, timeZone),
        startTime,
        timeZone,
      )

      this.logger.info('Creating P2P job')
      jobId = await this.createJob({
        name,
        templates: [
          {
            is_default: true,
            title: P2P_JOB_DEFAULTS.TEMPLATE_TITLE,
            text: scriptText,
            media: {
              media_type: 'IMAGE',
              media_id: mediaId,
              title: imageInfo.title || P2P_JOB_DEFAULTS.TEMPLATE_TITLE,
            },
          },
        ],
        didState,
        didNpaSubset,
        identityId,
        scheduledDate: dateOnly,
        scheduleId,
        agentIds,
      })
      this.logger.info(`Job created with ID: ${jobId}`)

      this.logger.info(`Assigning list ${listId} to job ${jobId}`)
      await this.assignListToJob(jobId, listId, { campaignId, scheduleId })
      this.logger.info('List assigned successfully')

      this.logger.info(
        `P2P job creation completed successfully for campaign ${campaignId}`,
      )

      return jobId
    } catch (error) {
      // A BadRequestException carries a user-fixable Peerly content
      // rejection (peerlyErrorHandling.service.ts) — don't bury it under
      // the generic 502.
      if (error instanceof BadRequestException) {
        throw error
      }
      const isListAssignmentFailure =
        error instanceof BadGatewayException &&
        error.message.includes(P2P_ERROR_MESSAGES.LIST_ASSIGNMENT_FAILED)
      if (isListAssignmentFailure) {
        throw error
      }
      this.logger.error(
        { error, scheduleId },
        P2P_ERROR_MESSAGES.JOB_CREATION_FAILED,
      )
      throw new BadGatewayException(P2P_ERROR_MESSAGES.JOB_CREATION_FAILED)
    }
  }

  // Edit-before-send. Templates are a destructive full-array overwrite on
  // Peerly's side, so the caller always sends the complete script + image —
  // media is re-created per edit (same orphan posture as a failed create).
  async updatePeerlyP2pJob({
    jobId,
    campaignId,
    imageInfo,
    scriptText,
    identityId,
    name,
    rescheduleDate,
    rescheduleStartTime,
    didState,
  }: UpdateP2pJobParams): Promise<void> {
    if (scriptText.length > P2P_SCRIPT_MAX_LENGTH) {
      throw new BadRequestException(P2P_ERROR_MESSAGES.SCRIPT_TOO_LONG)
    }

    try {
      const mediaId = await this.peerlyMediaService.createMedia({
        identityId,
        fileStream: imageInfo.fileStream,
        fileName: imageInfo.fileName,
        mimeType: imageInfo.mimeType,
        fileSize: imageInfo.fileSize,
        title: imageInfo.title,
      })

      let scheduleId: number | undefined
      if (rescheduleDate) {
        const startTime = resolveSendWindowStart(rescheduleStartTime)
        const timeZone = resolveSendWindowTimeZone(didState)
        scheduleId = await this.peerlyScheduleService.createSchedule(
          buildScheduleName(campaignId, rescheduleDate, startTime, timeZone),
          startTime,
          timeZone,
        )
      }

      const body = {
        account_id: this.accountNumber,
        ...(name && { name }),
        templates: [
          {
            is_default: true,
            title: P2P_JOB_DEFAULTS.TEMPLATE_TITLE,
            text: scriptText,
            media: {
              media_type: 'IMAGE',
              media_id: mediaId,
              title: imageInfo.title || P2P_JOB_DEFAULTS.TEMPLATE_TITLE,
            },
          },
        ],
        can_use_mms: true,
        ...(scheduleId &&
          rescheduleDate && {
            schedule_id: scheduleId,
            start_date: rescheduleDate,
            end_date: replyWindowEndDate(rescheduleDate),
          }),
      }

      this.logger.debug({ body }, `Updating Peerly job ${jobId} with body:`)
      try {
        await this.peerlyHttpService.put(`/1to1/jobs/${jobId}`, body)
      } catch (error) {
        // Same parse as createJob: a Peerly content rejection
        // (Errors.templates) surfaces as an actionable 400, not a blanket
        // 502 (ENG-10981).
        await this.peerlyErrorHandling.handleApiError({
          error,
          logger: this.logger,
        })
      }
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error
      }
      this.logger.error({ error }, P2P_ERROR_MESSAGES.JOB_UPDATE_FAILED)
      throw new BadGatewayException(P2P_ERROR_MESSAGES.JOB_UPDATE_FAILED)
    }
  }

  // identity_id is an optional filter on GET /1to1/jobs (List Jobs docs);
  // account scope returns every identity's jobs in one read, which is what
  // the admin queue wants instead of a fan-out per identity.
  async listAccountJobs(): Promise<PeerlyJob[]> {
    try {
      const response = await this.peerlyHttpService.get<PeerlyJob[]>(
        `/1to1/jobs?account_id=${this.accountNumber}`,
      )
      return response.data
    } catch (error) {
      this.logger.error({ error }, P2P_ERROR_MESSAGES.RETRIEVE_JOBS_FAILED)
      throw new BadGatewayException(P2P_ERROR_MESSAGES.RETRIEVE_JOBS_FAILED)
    }
  }

  // Peerly has no DELETE verb for jobs: cancellation is a status write on
  // DELETE /1to1/jobs/{id} (204). The endpoint is documented but missing
  // from Peerly's llms.txt index
  // (https://api-docs.peerly.com/reference/delete-1to1-sms-job). See
  // scratch/voter-outreach/research/peerly-job-cancel.md.
  async deleteJob(jobId: string): Promise<void> {
    try {
      this.logger.debug(`Deleting P2P job ${jobId}`)
      await this.peerlyHttpService.delete(`/1to1/jobs/${jobId}`)
    } catch (error) {
      // Already-deleted is the desired state, not a failure: cancel retries
      // after a refund failure re-run this delete, and treating the 404 as
      // fatal would strand the row pending with the vendor job already gone.
      if (isAxiosError(error) && error.response?.status === 404) {
        this.logger.debug(`P2P job ${jobId} already deleted; treating as done`)
        return
      }
      this.logger.error({ error }, P2P_ERROR_MESSAGES.DELETE_JOB_FAILED)
      throw new BadGatewayException(P2P_ERROR_MESSAGES.DELETE_JOB_FAILED)
    }
  }

  // The send trigger: books Peerly's paid canvassers for the job. Their
  // team reviews the request; approval lands on the job as
  // canvassers_schedule.approved. One open request per job — reschedules
  // must clearCanvassers first.
  // A booked job still sends nothing while its status is paused
  // ("Inactive" in Peerly's UI), and Peerly never flips it — activation is
  // an explicit update (update-job-details doc; learned live 2026-09-08
  // when an approved prod job sat inactive). The update endpoint
  // overwrites the WHOLE templates array with whatever is passed, so this
  // re-reads the job and echoes its templates (media by reference) rather
  // than risking a bare status write clearing the message.
  // `window` (null for legacy rows with no stored time) lets the activation
  // PUT also repoint a job whose schedule predates honoring the send time:
  // the name marker says which hours the current schedule was minted with,
  // so aligned jobs cost no extra vendor call.
  async activateJob(
    jobId: string,
    window: JobSendWindow | null = null,
  ): Promise<void> {
    const job = await this.getJob(jobId)
    const realigned = window
      ? await this.realignSchedule(job, window)
      : undefined
    try {
      await this.peerlyHttpService.put(`/1to1/jobs/${jobId}`, {
        account_id: this.accountNumber,
        status: 'active',
        ...(realigned && {
          schedule_id: realigned,
          start_date: window?.date,
        }),
        // Written on every activation, not only a realign, so a job created
        // before the 14-day window still gets it when it goes live.
        end_date: replyWindowEndDate(
          realigned && window ? window.date : job.start_date,
        ),
        can_use_mms: job.can_use_mms,
        templates: job.templates.map((template) => ({
          is_default: template.is_default,
          title: template.title,
          text: template.text,
          ...(template.media && {
            media: {
              media_type: template.media.media_type,
              media_id: template.media.media_id,
              title: template.media.title,
            },
          }),
        })),
      })
    } catch (error) {
      await this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
        context: {
          customMessage: P2P_ERROR_MESSAGES.ACTIVATE_JOB_FAILED,
        },
      })
    }
  }

  // Best-effort: a failed mint must not block activation (the job would
  // then never send), so it logs and the PUT keeps the existing schedule.
  private async realignSchedule(
    job: PeerlyJob,
    { campaignId, date, startTime, state }: JobSendWindow,
  ): Promise<number | undefined> {
    const timeZone = resolveSendWindowTimeZone(state)
    const marker = scheduleWindowMarker(date, startTime, timeZone)
    if (job.schedule_details?.schedule_name?.includes(marker)) return undefined
    try {
      return await this.peerlyScheduleService.createSchedule(
        buildScheduleName(campaignId, date, startTime, timeZone),
        startTime,
        timeZone,
      )
    } catch (err) {
      this.logger.error(
        { err, jobId: job.id, date, startTime },
        'Could not re-mint the job schedule at the honored send time; ' +
          'activating on the existing schedule',
      )
      return undefined
    }
  }

  // Staff date edit: repoints the job's send window without touching the
  // message. The update PUT overwrites the whole templates array, so the
  // job is read first and its templates echoed by media_id — the
  // activateJob pattern — while the reschedule mints a fresh schedule and
  // sets start/end to the new local day, the same derivation the create
  // path used for the original date.
  async updateJobSchedule({
    jobId,
    campaignId,
    date,
    startTime,
    state,
  }: JobSendWindow & { jobId: string }): Promise<void> {
    const job = await this.getJob(jobId)
    try {
      const timeZone = resolveSendWindowTimeZone(state)
      const scheduleId = await this.peerlyScheduleService.createSchedule(
        buildScheduleName(campaignId, date, startTime, timeZone),
        startTime,
        timeZone,
      )
      await this.peerlyHttpService.put(`/1to1/jobs/${jobId}`, {
        account_id: this.accountNumber,
        // Echoed like templates: this runs on approve-activated jobs, and
        // a full-replace PUT that defaulted status back to paused would
        // silently deactivate the send (the 2026-09-08 failure mode
        // activateJob exists for).
        status: job.status,
        can_use_mms: job.can_use_mms,
        templates: job.templates.map((template) => ({
          is_default: template.is_default,
          title: template.title,
          text: template.text,
          ...(template.media && {
            media: {
              media_type: template.media.media_type,
              media_id: template.media.media_id,
              title: template.media.title,
            },
          }),
        })),
        schedule_id: scheduleId,
        start_date: date,
        end_date: replyWindowEndDate(date),
      })
    } catch (error) {
      await this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
        context: {
          customMessage: P2P_ERROR_MESSAGES.JOB_UPDATE_FAILED,
        },
      })
    }
  }

  // After the send, moves the job off its send-window schedule (which closes
  // at the 9pm cutoff every day) onto an all-hours one, so the candidate can
  // answer replies at any hour for the rest of the reply window. Only after
  // the send: canvassers and CAS read the send-window schedule as the hours
  // to send in. Echoes status and templates like updateJobSchedule, since
  // the PUT replaces them.
  async openReplySchedule(job: PeerlyJob): Promise<void> {
    try {
      await this.peerlyHttpService.put(`/1to1/jobs/${job.id}`, {
        account_id: this.accountNumber,
        status: job.status,
        can_use_mms: job.can_use_mms,
        templates: job.templates.map((template) => ({
          is_default: template.is_default,
          title: template.title,
          text: template.text,
          ...(template.media && {
            media: {
              media_type: template.media.media_type,
              media_id: template.media.media_id,
              title: template.media.title,
            },
          }),
        })),
        schedule_id: P2P_REPLY_SCHEDULE_ID,
        start_date: job.start_date,
        end_date: replyWindowEndDate(job.start_date),
      })
    } catch (error) {
      await this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
        context: {
          customMessage: P2P_ERROR_MESSAGES.JOB_UPDATE_FAILED,
        },
      })
    }
  }

  async requestCanvassers(
    jobId: string,
    {
      date,
      startTime,
      state,
    }: { date?: string; startTime?: string; state?: string | null } = {},
  ): Promise<void> {
    try {
      // Peerly validates requested_initials against the REQUESTING user —
      // the API login this service authenticates as — not the human who
      // clicked approve (whose initials it 400s as "invalid user
      // initials"). So the initials are always derived from the
      // authenticated Peerly user, never taken from a caller.
      const user = await this.peerlyHttpService.getAuthenticatedUser()
      const initials =
        `${user.first_name.charAt(0)}${user.last_name.charAt(0)}`.toUpperCase()
      // The send window opens at the candidate's chosen wall-clock time
      // (design settled 2026-09-16) and always closes at the 9pm compliance
      // cutoff, read in the candidate's zone rather than Peerly's LOCAL
      // (per-contact) mode: LOCAL made every job open in one wave per
      // contact zone, so the canvass team had to revisit small jobs all day
      // (vendor request 2026-09-28). Sent explicitly as a CUSTOM window
      // rather than relying on the vendor's ANY_TIME default semantics;
      // callers with no stored time keep the 9am open.
      await this.peerlyHttpService.post(`/v2/p2p/${jobId}/request_canvassers`, {
        requested_initials: initials,
        ...(date && { requested_date: date }),
        requested_timeframe: 'CUSTOM',
        requested_start_time: `${resolveSendWindowStart(startTime)}:00`,
        requested_end_time: `${SEND_WINDOW_END}:00`,
        requested_timezone: resolveSendWindowTimeZone(state),
      })
    } catch (error) {
      // A 400 here is CAS-actionable (e.g. a request already open) — keep
      // Peerly's own message via the shared parser instead of a blanket 502.
      await this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
        context: {
          customMessage: P2P_ERROR_MESSAGES.REQUEST_CANVASSERS_FAILED,
        },
      })
    }
  }

  async clearCanvassers(jobId: string): Promise<void> {
    try {
      await this.peerlyHttpService.post(`/v2/p2p/${jobId}/clear_canvassers`)
    } catch (error) {
      // Nothing-to-clear is the desired state: a 404/400 for a job with no
      // open request must not fail the caller (edit clears defensively).
      if (
        isAxiosError(error) &&
        (error.response?.status === 404 || error.response?.status === 400)
      ) {
        this.logger.debug(
          `No canvasser request to clear on job ${jobId}; treating as done`,
        )
        return
      }
      this.logger.error({ error }, P2P_ERROR_MESSAGES.CLEAR_CANVASSERS_FAILED)
      throw new BadGatewayException(P2P_ERROR_MESSAGES.CLEAR_CANVASSERS_FAILED)
    }
  }

  // Peerly's test jobs (P2P-TEST) hang off a real job and are what their
  // platform's own "send test" button drives.
  async createTestJob(jobId: string): Promise<string> {
    try {
      const response = await this.peerlyHttpService.post(
        `/v2/p2p/${jobId}/tests`,
      )
      const validated = this.peerlyHttpService.validateResponse(
        response.data,
        CreateTestJobResponseDto,
        'create test job',
      )
      return validated.id
    } catch (error) {
      // No customMessage: a Peerly 4xx here is CAS-actionable, so the
      // shared parser keeps Peerly's own message.
      return this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
      })
    }
  }

  // Sends the test job's template to ONE explicitly supplied 10-digit
  // phone — a real text to a real handset, so the number must always be
  // operator-typed, never derived from campaign or contact data.
  //
  // Peerly requires BOTH the number and the id of the test list that
  // number sits on, and rejects the call outright when the list id is
  // missing (https://api-docs.peerly.com/reference/send-test-message).
  // PeerlyTestListService is what resolves that id.
  async sendTestMessage(
    testJobId: string,
    phone: string,
    testListId: number,
  ): Promise<void> {
    try {
      await this.peerlyHttpService.post(
        `/1to1/jobs/${testJobId}/send_test_message`,
        { test_contact_phone: phone, test_list_id: String(testListId) },
      )
    } catch (error) {
      const rejection = peerlyTestSendRejectionMessage(error)
      return this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
        context: rejection
          ? {
              expectedRejection: true,
              httpExceptionClass: BadRequestException,
              customMessage: rejection,
            }
          : undefined,
      })
    }
  }

  async getJobDetailedStats(
    jobId: string,
    range: { startDate: string; endDate: string },
  ): Promise<{
    sentTotal: number
    receivedTotal: number
    delivered: number
    deliveryFailed: number
    deliveryUnconfirmed: number
    totalCost: number
  }> {
    try {
      // date_range is required and Peerly scans the whole span server-side;
      // Peerly retains ~90 days, so callers always pass the job's own
      // lifetime as a CUSTOM window rather than a full-year scan.
      const response = await this.peerlyHttpService.get(
        `/v2/p2p/${jobId}/detailedstats`,
        {
          params: {
            date_range: 'CUSTOM',
            start_date: range.startDate,
            end_date: range.endDate,
          },
        },
      )
      const stats = this.peerlyHttpService.validateResponse(
        response.data,
        JobDetailedStatsResponseDto,
        'job detailed stats',
      )
      // Key names inside the count maps aren't documented (docs say
      // "RX/TX SUCCESS/FAIL"), so counts sum by direction prefix.
      const sumBy = (
        record: Record<string, number> | undefined,
        prefix: string,
      ) =>
        Object.entries(record ?? {})
          .filter(([key]) => key.toUpperCase().startsWith(prefix))
          .reduce((total, [, count]) => total + count, 0)
      const receipts = {
        ...(stats.delivery_receipts ?? {}),
      }
      for (const [key, count] of Object.entries(
        stats.mms_delivery_receipts ?? {},
      )) {
        receipts[key] = (receipts[key] ?? 0) + count
      }
      return {
        sentTotal:
          sumBy(stats.messages, 'TX') + sumBy(stats.mms_messages, 'TX'),
        receivedTotal:
          sumBy(stats.messages, 'RX') + sumBy(stats.mms_messages, 'RX'),
        delivered: receipts['Delivered'] ?? 0,
        deliveryFailed: receipts['Delivery Failed'] ?? 0,
        deliveryUnconfirmed: receipts['Delivery Unconfirmed'] ?? 0,
        totalCost: stats.total_cost ?? 0,
      }
    } catch (error) {
      this.logger.error({ error }, P2P_ERROR_MESSAGES.JOB_STATS_FAILED)
      throw new BadGatewayException(P2P_ERROR_MESSAGES.JOB_STATS_FAILED)
    }
  }

  /**
   * One job's state at the vendor. Deadlined, unlike the writes around it: the
   * status sweep reads one job per open outreach in sequence, so a vendor that
   * accepts the connection and then says nothing would otherwise cost the whole
   * sweep 60 seconds per attempt and up to four attempts per row — minutes per
   * row, with the next pass starting before this one finished. The admin
   * console's job reads share the same bound for the same reason.
   *
   * The signal is created once per call, so it bounds all the retries together
   * rather than each attempt, and an aborted request surfaces as ERR_CANCELED,
   * which the retry predicate declines: the deadline ends the read instead of
   * starting another attempt.
   */
  async getJob(jobId: string): Promise<PeerlyJob> {
    try {
      this.logger.debug(`Getting job ${jobId}`)
      const response = await this.peerlyHttpService.get<PeerlyJob>(
        `/1to1/jobs/${jobId}`,
        {
          timeout: P2P_JOB_READ_TIMEOUT_MS,
          signal: AbortSignal.timeout(P2P_JOB_READ_TIMEOUT_MS),
        },
      )
      const { data: job } = response
      // The schema is a deliberate subset of PeerlyJob (the sweep's fields),
      // so the validated result is merged over the raw job rather than
      // replacing it — callers keep the full shape, the guarded fields keep
      // the parsed values.
      const validated = this.peerlyHttpService.validateResponse(
        job,
        GetJobResponseDto,
        'get job',
      )
      this.logger.debug({ job }, 'Fetched P2P Job:')
      return { ...job, ...validated }
    } catch (error) {
      this.logger.error({ error }, P2P_ERROR_MESSAGES.RETRIEVE_JOB_FAILED)
      throw new BadGatewayException(P2P_ERROR_MESSAGES.RETRIEVE_JOB_FAILED)
    }
  }

  // getJob for a job id staff typed or may have deleted in Peerly's own
  // console: a job Peerly does not have is null, not a 502. Peerly's docs
  // list only 200 and 400 for this read, so both 400 and 404 mean "no such
  // job"; anything else is still a vendor failure.
  async findJob(jobId: string): Promise<PeerlyJob | null> {
    try {
      const response = await this.peerlyHttpService.get<PeerlyJob>(
        `/1to1/jobs/${encodeURIComponent(jobId)}`,
        {
          timeout: P2P_JOB_READ_TIMEOUT_MS,
          signal: AbortSignal.timeout(P2P_JOB_READ_TIMEOUT_MS),
        },
      )
      const validated = this.peerlyHttpService.validateResponse(
        response.data,
        GetJobResponseDto,
        'get job',
      )
      return { ...response.data, ...validated }
    } catch (error) {
      if (
        isAxiosError(error) &&
        (error.response?.status === 404 || error.response?.status === 400)
      ) {
        return null
      }
      this.logger.error({ error }, P2P_ERROR_MESSAGES.RETRIEVE_JOB_FAILED)
      throw new BadGatewayException(P2P_ERROR_MESSAGES.RETRIEVE_JOB_FAILED)
    }
  }

  private async createJob({
    name,
    templates,
    didState,
    didNpaSubset = [],
    identityId,
    scheduledDate,
    scheduleId,
    agentIds = [],
  }: CreateJobParams): Promise<string> {
    const hasMms = templates.some((t) => !!t.media)

    const body = {
      account_id: this.accountNumber,
      name,
      templates,
      did_state: didState,
      ...(didNpaSubset.length > 0 && { did_npa_subset: didNpaSubset }),
      can_use_mms: hasMms,
      schedule_id: scheduleId,
      ...(identityId && { identity_id: identityId }),
      ...(agentIds.length > 0 && { agent_ids: agentIds }),
      ...(scheduledDate && {
        start_date: scheduledDate,
        end_date: replyWindowEndDate(scheduledDate),
      }),
    }

    try {
      this.logger.debug({ body }, 'Creating Peerly job with body:')
      const response = await this.peerlyHttpService.post('/1to1/jobs', body)

      const { data } = response
      const validated = this.peerlyHttpService.validateResponse(
        data,
        CreateJobResponseDto,
        'create job',
      )

      let jobId: string | undefined = validated.id || undefined

      if (!jobId) {
        const locationHeader = String(
          response.headers?.[Headers.LOCATION.toLowerCase()] ?? '',
        )
        if (locationHeader) {
          jobId = locationHeader.split('/').pop()
        }
      }

      if (!jobId) {
        this.logger.error(
          { headers: response.headers, data },
          'Job created but no job ID found in response',
        )
        throw new BadGatewayException(
          'Job creation succeeded but job ID not found in response body or headers.',
        )
      }

      this.logger.info(`Created job with ID: ${jobId}`)
      return jobId
    } catch (error) {
      return this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
      })
    }
  }

  private async assignListToJob(
    jobId: string,
    listId: number,
    context?: { campaignId?: number; scheduleId?: number },
  ): Promise<void> {
    try {
      await this.peerlyHttpService.post(`/1to1/jobs/${jobId}/assignlist`, {
        list_id: listId,
      })
    } catch (error) {
      return this.peerlyErrorHandling.handleApiError({
        error,
        context: {
          customMessage: P2P_ERROR_MESSAGES.LIST_ASSIGNMENT_FAILED,
          recoveryInfo: {
            jobId,
            listId,
            ...(context?.campaignId != null && {
              campaignId: context.campaignId,
            }),
            ...(context?.scheduleId != null && {
              scheduleId: context.scheduleId,
            }),
          },
        },
        logger: this.logger,
      })
    }
  }
}
