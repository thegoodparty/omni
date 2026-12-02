import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common'
import { ZodValidationPipe } from 'nestjs-zod'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { ElectedOffice, User } from '../../generated/prisma'
import { addMonths, subDays } from 'date-fns'
import { formatInTimeZone, toZonedTime } from 'date-fns-tz'
import { ReqElectedOffice } from '@/electedOffice/decorators/ReqElectedOffice.decorator'
import { UseElectedOffice } from '@/electedOffice/decorators/UseElectedOffice.decorator'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { UserOrM2MGuard } from '@/electedOffice/guards/UserOrM2M.guard'
import { IncomingRequest } from '@/authentication/authentication.types'
import { effectiveUser } from '@/authentication/util/effectiveUser.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'
import {
  MeetingDateParam,
  MeetingDateParamSchema,
} from '../schemas/meetingDateParam.schema'
import {
  BriefingDispatchOutcomeSchema,
  BriefingDispatchPreviewSchema,
  DispatchMeetingAgentDto,
  DispatchMeetingAgentSchema,
  DispatchPreviewQuery,
  DispatchPreviewQuerySchema,
} from '../schemas/dispatchMeetingAgent.schema'
import {
  UserAgendaFinalizeRequest,
  UserAgendaFinalizeRequestSchema,
  UserAgendaFinalizeResponseSchema,
  UserAgendaPresignRequest,
  UserAgendaPresignRequestSchema,
  UserAgendaPresignResponseSchema,
} from '../schemas/userAgendaUpload.schema'
import {
  BriefingSeedRequestDto,
  BriefingSeedRequestSchema,
  BriefingSeedResponseSchema,
} from '../schemas/briefingSeed.schema'
import { BriefingSeedService } from '../services/briefingSeed.service'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'
import { StatedFirstMeetingService } from '../services/statedFirstMeeting.service'
import { UserAgendaUploadService } from '../services/userAgendaUpload.service'
import { dayInZone } from '../util/meetingWindow.util'
import {
  type MeetingListItem,
  type MeetingsListResponse,
  MeetingsListResponseSchema,
  type StatedFirstMeeting,
  StatedFirstMeetingSchema,
} from '@goodparty_org/contracts'
import { isJsonObject } from '@/shared/util/objects.util'
import type { Prisma } from '../../generated/prisma'

// A stated first meeting with no schedule to take a length from. Serve
// onboarding's own fallback is the same two hours.
const DEFAULT_STATED_MEETING_MINUTES = 120

const stringOrEmpty = (value: string | undefined): string =>
  typeof value === 'string' ? value : ''

// A PMF Engine schedule is read as it was written, so its zone may not be
// one. The list reads its days in UTC then, rather than failing.
const isTimeZone = (value: string | undefined): value is string =>
  typeof value === 'string' &&
  !Number.isNaN(toZonedTime(new Date(0), value).getTime())

// The JSONB cache, when it is a plain object. `null`, an absent column and a
// non-object all read as "no cache", which sends the caller to the S3 fallback.
const jsonObjectOrNull = (
  value: Prisma.JsonValue | undefined,
): Record<string, unknown> | null => (isJsonObject(value) ? value : null)

@Controller('meetings')
export class MeetingsBriefingsController {
  constructor(
    private readonly meetingBriefings: MeetingBriefingsService,
    private readonly statedFirstMeetings: StatedFirstMeetingService,
    private readonly userAgendaUploads: UserAgendaUploadService,
    private readonly briefingSeed: BriefingSeedService,
    private readonly s3: S3Service,
  ) {}

  @UseElectedOffice()
  @Get()
  @ResponseSchema(MeetingsListResponseSchema)
  async list(
    @ReqElectedOffice() electedOffice: ElectedOffice,
  ): Promise<MeetingsListResponse> {
    const schedule = await this.meetingBriefings.loadLatestScheduleForOrg(
      electedOffice.organizationSlug,
    )
    const knownSchedule = schedule?.status === 'found' ? schedule : null

    const now = new Date()
    const windowFrom = parseIsoDateAsUTC(
      formatInTimeZone(subDays(now, 60), 'UTC', 'yyyy-MM-dd'),
    )
    const windowTo = addMonths(now, 3)

    // The official's own first meeting shapes the list until its day passes:
    // it stands in for the schedule's meeting that day, and the schedule's
    // earlier ones are not theirs.
    const statedMeeting = await this.statedFirstMeetings.forOffice(
      electedOffice.id,
    )
    // "Today" is the day on the meeting's own clock, the same day the
    // dispatch gate reads (meetingWindow.util.ts). In UTC a Thursday evening
    // meeting in the US is already yesterday's, so it would leave the list
    // hours before it starts while the gate still briefs it.
    const meetingTimezone =
      knownSchedule || statedMeeting
        ? await this.meetingBriefings.meetingTimezone(
            electedOffice.organizationSlug,
            schedule,
          )
        : undefined
    const today = dayInZone(
      now,
      isTimeZone(meetingTimezone) ? meetingTimezone : 'UTC',
    )
    const stated =
      statedMeeting && statedMeeting.meetingDate >= today ? statedMeeting : null

    const projectedDates = knownSchedule
      ? this.meetingBriefings.projectMeetingDates({
          schedule: knownSchedule,
          from: windowFrom,
          to: windowTo,
        })
      : []

    const briefingRows = await this.meetingBriefings.findMany({
      where: {
        electedOfficeId: electedOffice.id,
        meetingDate: { gte: windowFrom, lte: windowTo },
      },
      select: {
        meetingDate: true,
        meetingTime: true,
        meetingTimezone: true,
        artifact: true,
      },
    })

    const byDate = new Map<string, MeetingListItem>()

    // A PMF Engine schedule is read as it was written, so its fields are held
    // to their types here: one malformed artifact must not fail the list.
    const fromSchedule = knownSchedule && {
      meetingTime: stringOrEmpty(knownSchedule.time),
      meetingTimezone: stringOrEmpty(knownSchedule.timezone),
      durationMinutes:
        typeof knownSchedule.duration_minutes === 'number'
          ? knownSchedule.duration_minutes
          : 0,
      meetingName: stringOrEmpty(knownSchedule.meeting_name),
      location: stringOrEmpty(knownSchedule.location),
    }

    if (fromSchedule) {
      for (const date of projectedDates) {
        if (date < today) continue
        if (stated && date <= stated.meetingDate) continue
        byDate.set(date, {
          ...fromSchedule,
          meetingDate: date,
          hasBriefing: false,
          userAgendaStatus: null,
          userAgendaReason: null,
          source: 'schedule',
        })
      }
    }

    if (stated) {
      byDate.set(stated.meetingDate, {
        durationMinutes: DEFAULT_STATED_MEETING_MINUTES,
        meetingName: '',
        location: '',
        ...fromSchedule,
        ...stated,
        meetingTimezone: meetingTimezone ?? '',
        hasBriefing: false,
        userAgendaStatus: null,
        userAgendaReason: null,
        source: 'official',
      })
    }

    for (const row of briefingRows) {
      const date = formatInTimeZone(row.meetingDate, 'UTC', 'yyyy-MM-dd')
      const existing = byDate.get(date)
      const artifactName = stringOrEmpty(row.artifact?.meeting_name)
      const artifactLocation = stringOrEmpty(row.artifact?.location)
      const official = existing?.source === 'official' ? existing : null
      byDate.set(date, {
        meetingDate: date,
        meetingTime: official?.meetingTime ?? row.meetingTime,
        meetingTimezone: official?.meetingTimezone ?? row.meetingTimezone,
        durationMinutes:
          existing?.durationMinutes ?? fromSchedule?.durationMinutes ?? 0,
        meetingName:
          artifactName ||
          existing?.meetingName ||
          fromSchedule?.meetingName ||
          '',
        location:
          artifactLocation ||
          existing?.location ||
          fromSchedule?.location ||
          '',
        hasBriefing: true,
        userAgendaStatus: existing?.userAgendaStatus ?? null,
        userAgendaReason: existing?.userAgendaReason ?? null,
        source: existing?.source ?? 'schedule',
      })
    }

    // Layer in user-agenda statuses last so the GET row reflects the latest
    // user-upload state regardless of whether a briefing row exists yet
    // (the briefing row appears only AFTER the dispatched run completes).
    // The query is scoped to the same window as the meeting projection so
    // upload rows for off-list dates (no projected schedule entry, no
    // briefing row yet) still appear as their own list rows. Past-date
    // uploads within the window are also surfaced — the presign/finalize
    // endpoints accept any meetingDate, so a user who uploaded for a
    // recent meeting must still see its status (otherwise their submission
    // silently disappears from the list).
    const userAgendaStatuses =
      await this.userAgendaUploads.getStatusForMeetings(electedOffice.id, {
        from: windowFrom,
        to: windowTo,
      })
    for (const [date, { status, reason }] of userAgendaStatuses) {
      const existing = byDate.get(date)
      if (existing) {
        byDate.set(date, {
          ...existing,
          userAgendaStatus: status,
          userAgendaReason: reason,
        })
        continue
      }
      // Off-list date: user uploaded an agenda for a meeting we don't have a
      // schedule entry or briefing row for. Surface as a row so the agenda is
      // visible — fill the schedule-only fields with placeholders.
      byDate.set(date, {
        meetingDate: date,
        meetingTime: '',
        meetingTimezone: '',
        durationMinutes: 0,
        meetingName: '',
        location: '',
        hasBriefing: false,
        userAgendaStatus: status,
        userAgendaReason: reason,
        source: 'schedule',
      })
    }

    const meetings = [...byDate.values()].sort((a, b) =>
      a.meetingDate.localeCompare(b.meetingDate),
    )

    return { scheduleKnown: !!knownSchedule, meetings }
  }

  // Serve onboarding saves the day and time an official gives when the
  // schedule's first meeting is wrong, and clears it when they take the
  // schedule's after all.
  @UseElectedOffice()
  @Put('first-meeting')
  @ResponseSchema(StatedFirstMeetingSchema)
  setFirstMeeting(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Body(new ZodValidationPipe(StatedFirstMeetingSchema))
    body: StatedFirstMeeting,
  ): Promise<StatedFirstMeeting> {
    return this.statedFirstMeetings.set(electedOffice.id, body)
  }

  @UseElectedOffice()
  @Delete('first-meeting')
  @HttpCode(HttpStatus.NO_CONTENT)
  async clearFirstMeeting(
    @ReqElectedOffice() electedOffice: ElectedOffice,
  ): Promise<void> {
    await this.statedFirstMeetings.clear(electedOffice.id)
  }

  @UseElectedOffice()
  @Get(':date/briefing')
  async getBriefing(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param(new ZodValidationPipe(MeetingDateParamSchema))
    { date }: MeetingDateParam,
  ) {
    const row = await this.meetingBriefings.model.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: electedOffice.id,
          meetingDate: parseIsoDateAsUTC(date),
        },
      },
    })
    if (!row) {
      const schedule = await this.meetingBriefings.loadLatestScheduleForOrg(
        electedOffice.organizationSlug,
      )
      const info = schedule?.status === 'found' ? schedule : null
      const stated = await this.statedFirstMeetings.forOffice(electedOffice.id)
      const official = stated?.meetingDate === date ? stated : null
      return {
        status: 'awaiting_agenda',
        meetingDate: date,
        meetingName: info?.meeting_name ?? '',
        meetingTime: official?.meetingTime ?? info?.time ?? '',
        meetingTimezone: official
          ? await this.meetingBriefings.meetingTimezone(
              electedOffice.organizationSlug,
              schedule,
            )
          : (info?.timezone ?? ''),
        location: info?.location ?? '',
        durationMinutes: info?.duration_minutes ?? 0,
      }
    }

    // The row is the read: a gp-api run keeps its artifact in the JSONB column
    // and writes no object, and every row written since carries it. The S3
    // fallback is for a PMF Engine row from before this column had one, and
    // for a row whose cache was never filled.
    const cached = jsonObjectOrNull(row.artifact)
    if (cached !== null) return { ...cached, briefing_id: row.id }

    if (row.artifactBucket === null || row.artifactKey === null) {
      throw new NotFoundException()
    }
    const raw = await this.s3.getFile(row.artifactBucket, row.artifactKey)
    if (!raw) throw new NotFoundException()

    let artifact: Record<string, unknown>
    try {
      // JSON.parse returns unknown — cast to a record so we can spread it back
      // out alongside `briefing_id` for the client.
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      artifact = JSON.parse(raw) as Record<string, unknown>
    } catch {
      throw new NotFoundException()
    }
    return { ...artifact, briefing_id: row.id }
  }

  // Preview/dev-only deterministic seeding for e2e tests; the service rejects
  // the call on qa/prod. Scoped to the caller's own elected office.
  @UseElectedOffice()
  @Post('briefings/seed')
  @HttpCode(HttpStatus.CREATED)
  @ResponseSchema(BriefingSeedResponseSchema)
  async seedBriefing(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Body(new ZodValidationPipe(BriefingSeedRequestSchema))
    body: BriefingSeedRequestDto,
  ) {
    return this.briefingSeed.seed(electedOffice, body)
  }

  @UseGuards(UserOrM2MGuard)
  @Post('briefings/dispatch')
  async dispatchAgent(
    @Body(new ZodValidationPipe(DispatchMeetingAgentSchema))
    body: DispatchMeetingAgentDto,
    @Req() req: IncomingRequest,
  ) {
    // M2M callers (the bulk dispatch script, gp-admin) are trusted to dispatch
    // for any office. A user session may only dispatch for an office it owns —
    // passing the user id down enforces that and 403s an attempt against
    // someone else's office. Undefined (M2M) skips the ownership check.
    const requestingUserId = req.m2mToken ? undefined : effectiveUser(req)?.id
    const result = await this.meetingBriefings.dispatchManual(
      body.electedOfficeId,
      body.kind,
      body.useImminenceGate,
      requestingUserId,
    )
    // With the imminence gate on, a non-dispatch is an expected skip (no meeting
    // inside the window, or one already briefed), so return it as a 200 and let
    // the bulk caller tell "skipped" from a hard failure. Without the gate (the
    // UI button), a non-dispatch means context resolution failed → 404.
    if (!result.dispatched && !body.useImminenceGate) {
      throw new NotFoundException(
        'Could not resolve dispatch context for that elected office',
      )
    }
    return { dispatched: result.dispatched, kind: body.kind }
  }

  @UseGuards(UserOrM2MGuard)
  @Get('briefings/dispatch/preview')
  @ResponseSchema(BriefingDispatchPreviewSchema)
  previewDispatch(
    @Query(new ZodValidationPipe(DispatchPreviewQuerySchema))
    { electedOfficeId }: DispatchPreviewQuery,
    @Req() req: IncomingRequest,
  ) {
    const requestingUserId = req.m2mToken ? undefined : effectiveUser(req)?.id
    return this.meetingBriefings.previewManualDispatch(
      electedOfficeId,
      requestingUserId,
    )
  }

  /**
   * Self-serve landing catch-up: called client-side after the user lands on
   * the dashboard. Resolves the office from the authenticated user (not an
   * admin-supplied ID) and dispatches a briefing if the cron's gates would
   * allow it, skipping only the activity gate — landing already proves the
   * user is active. Distinct from the admin-only `briefings/dispatch` above.
   */
  @UseElectedOffice()
  @Post('dispatch-if-needed')
  @UseInterceptors(ZodResponseInterceptor)
  @ResponseSchema(BriefingDispatchOutcomeSchema)
  async dispatchIfNeeded(@ReqElectedOffice() electedOffice: ElectedOffice) {
    return this.meetingBriefings.dispatchBriefingIfDue(electedOffice)
  }

  /**
   * Step 1 of user-supplied agenda upload: returns a presigned S3 PUT URL
   * the browser uses to upload the PDF directly to the agent-run-inputs
   * bucket. No DB row is created here — finalizeUserAgenda creates the row
   * after the upload completes.
   */
  @UseElectedOffice()
  @Post(':date/briefing/agenda/presign')
  @ResponseSchema(UserAgendaPresignResponseSchema)
  async presignUserAgenda(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param(new ZodValidationPipe(MeetingDateParamSchema))
    { date }: MeetingDateParam,
    @Body(new ZodValidationPipe(UserAgendaPresignRequestSchema))
    body: UserAgendaPresignRequest,
  ) {
    return this.userAgendaUploads.createUploadPresign(electedOffice, date, body)
  }

  /**
   * Step 2 of user-supplied agenda upload (or sole step for URL paste):
   * persists the upload metadata and dispatches a fresh briefing run with
   * `agendaPacketUrl` set.
   */
  @UseElectedOffice()
  @Post(':date/briefing/agenda')
  @ResponseSchema(UserAgendaFinalizeResponseSchema)
  async finalizeUserAgenda(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @ReqUser() user: User,
    @Param(new ZodValidationPipe(MeetingDateParamSchema))
    { date }: MeetingDateParam,
    @Body(new ZodValidationPipe(UserAgendaFinalizeRequestSchema))
    body: UserAgendaFinalizeRequest,
  ) {
    const { experimentRunId } =
      await this.userAgendaUploads.finalizeAndDispatch(
        electedOffice,
        user.id,
        date,
        body,
      )
    return { experimentRunId, status: 'processing' as const }
  }
}
