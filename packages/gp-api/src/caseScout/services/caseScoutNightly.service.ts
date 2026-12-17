import { Injectable } from '@nestjs/common'
import { addMinutes, parseISO, subHours } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { PinoLogger } from 'nestjs-pino'
import { JobsService } from '@/jobs/jobs.service'
import {
  caseScoutEnabled,
  COVERED_SCOPES,
  filtersInternalAccounts,
  firstNightWindowHours,
  sessionCap,
} from '../caseScout.config'
import type { Manifest } from '../schemas/caseScoutState.schema'
import {
  QUERY_OVERLAP_MINUTES,
  segmentIntoSessions,
  selectNewSessions,
} from '../util/sessions.util'
import { CaseScoutMessagesService } from './caseScoutMessages.service'
import { CaseScoutStateService } from './caseScoutState.service'

// The caseScoutNightly schedule: claim the night, read the chats since the
// marker, split them into sessions and send one score job per session.
@Injectable()
export class CaseScoutNightlyService {
  constructor(
    private readonly state: CaseScoutStateService,
    private readonly messages: CaseScoutMessagesService,
    private readonly jobs: JobsService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CaseScoutNightlyService.name)
  }

  async runNight(): Promise<void> {
    if (!caseScoutEnabled()) {
      this.logger.info('Case scout is off; skipping the night')
      return
    }
    const now = new Date()
    const runId = formatInTimeZone(now, 'UTC', 'yyyy-MM-dd')

    await this.state.claimNight(runId, now)

    const manifest =
      (await this.state.readManifest(runId)) ??
      (await this.state.createManifest(await this.buildManifest(runId, now)))

    const scoredSessionIds = manifest.sessions
      .filter((session) => COVERED_SCOPES.has(session.scope))
      .map((session) => session.sessionId)
    if (scoredSessionIds.length === 0) {
      await this.jobs.sendMany('caseScoutDraft', [
        { data: { runId }, key: runId },
      ])
    } else {
      await this.jobs.sendMany(
        'caseScoutScoreSession',
        scoredSessionIds.map((sessionId) => ({
          data: { runId, sessionId },
          key: `${sessionId}:${runId}`,
        })),
      )
    }
    this.logger.info(
      {
        runId,
        sessions: manifest.sessions.length,
        toScore: scoredSessionIds.length,
      },
      'Case scout night fanned out',
    )
  }

  private async buildManifest(runId: string, now: Date): Promise<Manifest> {
    const marker = await this.state.readMarker()
    const lastSessionStart = marker.lastSessionStart ?? null
    const windowStart = lastSessionStart
      ? addMinutes(parseISO(lastSessionStart), -QUERY_OVERLAP_MINUTES)
      : addMinutes(
          subHours(now, firstNightWindowHours()),
          -QUERY_OVERLAP_MINUTES,
        )
    const isInternalFilter = filtersInternalAccounts()
    const messages = await this.messages.readSince(
      windowStart,
      isInternalFilter,
    )
    const processedSessionIds = marker.processedSessionIds ?? []
    const { kept } = selectNewSessions(
      segmentIntoSessions(messages),
      processedSessionIds,
      sessionCap(),
    )
    return {
      runId,
      startedAt: now.toISOString(),
      sessions: kept.map((session) => ({
        sessionId: session.sessionId,
        conversationId: session.conversationId,
        scope: session.scope,
        startedAt: session.startedAt.toISOString(),
        messageIds: session.messages.map((message) => message.messageId),
      })),
    }
  }
}
