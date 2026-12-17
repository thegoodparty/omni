import { randomUUID } from 'crypto'
import { createHmac } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { addMinutes, getUnixTime, parseISO } from 'date-fns'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { CaseScoutHandoffSchema } from '@goodparty_org/contracts'
import {
  AgentMessageRole,
  CaseScoutOutcome,
  CaseScoutScoreStatus,
  ChatMessageRole,
  ChatScope,
} from '@/generated/prisma'
import { JobsService } from '@/jobs/jobs.service'
import { useTestService } from '@/test-service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { SlackChannel } from '@/vendors/slack/slackService.types'
import { SCORING_MODEL } from '../caseScout.prompts'
import {
  BundleSchema,
  ManifestSchema,
  RecordSchema,
  SessionScoreSchema,
  type LedgerLine,
  type Marker,
} from '../schemas/caseScoutState.schema'
import { DraftedCaseSchema } from '../schemas/draftedCase.schema'
import type { ScoreResponse } from '../schemas/caseScoutModel.schema'
import { CaseScoutCaseListsService } from '../services/caseScoutCaseLists.service'
import {
  CaseScoutModelService,
  ScoreParseError,
} from '../services/caseScoutModel.service'
import { SecondReadCallError, WITHHELD_NEEDS_SETUP } from '../util/gate.util'
import { CaseScoutStateService } from '../services/caseScoutState.service'

// Drives the real caseScoutNightly schedule and lets the real score and
// draft workers run (src/jobs/AGENTS.md § Tests). Only the edges are
// stubbed: the three model calls, the GitHub case-list read and Slack.
// The Delegate webhook is a real HTTP server on localhost, and the scout's
// state is in the test database's case_scout_night and case_scout_session.
const service = useTestService({ jobs: true })

const RUN_ID = '2026-11-16'
// What each stubbed call reports it cost; the estimate is $0.75 a call.
const SCORE_CALL_USD = 0.25
const DRAFT_CALL_USD = 0.125
const GATE_CALL_USD = 0.0625
const NOW = parseISO('2026-11-16T09:17:00.000Z')
const WEBHOOK_KEY = Buffer.from('a-test-key-for-the-handoff-only!')
const WEBHOOK_SECRET = `whsec_${WEBHOOK_KEY.toString('base64')}`

let scoreFor: (sessionId: string) => ScoreResponse | Error
let draftFor: (sessionId: string) => string | Error
let secondReadAnswer: () => Promise<string>
let transcripts: string[]
let notes: { text: string; channel: SlackChannel }[]
let slackAnswer: () => string | undefined

type WebhookRequest = { headers: IncomingHttpHeaders; body: string }
let webhook: Server
let webhookUrl: string
let requests: WebhookRequest[]
let webhookStatus: () => number

beforeAll(async () => {
  webhook = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      requests.push({
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })
      res.statusCode = webhookStatus()
      res.end()
    })
  })
  await new Promise<void>((resolve) => webhook.listen(0, '127.0.0.1', resolve))
  const { port } = webhook.address() as AddressInfo
  webhookUrl = `http://127.0.0.1:${port}/hooks/case-scout`
})

afterAll(async () => {
  await new Promise((resolve) => webhook.close(resolve))
})

const sendToDelegate = () => {
  vi.stubEnv('CASE_SCOUT_SEND_TO_DELEGATE', 'true')
  vi.stubEnv('CASE_SCOUT_DELEGATE_WEBHOOK_URL', webhookUrl)
  vi.stubEnv('CASE_SCOUT_DELEGATE_WEBHOOK_SECRET', WEBHOOK_SECRET)
}

const nightRow = () =>
  service.prisma.caseScoutNight.findUnique({ where: { runId: RUN_ID } })

const handoffJson = async (): Promise<string | undefined> =>
  (await nightRow())?.handoff ?? undefined

// Tonight's lines only, as the draft job wrote them to case_scout_session.
const ledgerLines = async (): Promise<LedgerLine[]> => {
  const rows = await service.prisma.caseScoutSession.findMany({
    where: { runId: RUN_ID, outcome: { not: null } },
    orderBy: { decidedAt: 'asc' },
  })
  return rows.map((row) => ({
    runId: row.runId,
    conversationId: row.conversationId ?? '',
    sessionId: row.sessionId,
    agentId: row.scope ?? '',
    severity: row.severity ?? 0,
    outcome: row.outcome as LedgerLine['outcome'],
    caseId: row.caseId,
    coveredBy: row.coveredBy,
    needsSetup: row.needsSetup,
    gateFailures: row.gateFailures,
    failureSummary: row.failureSummary,
    createdAt: (row.decidedAt ?? new Date()).toISOString(),
  }))
}

const record = async () => {
  const row = await nightRow()
  if (!row?.record) throw new Error('no record in the night row')
  return RecordSchema.parse(row.record)
}

const bundle = async () => {
  const row = await nightRow()
  if (!row?.bundle) throw new Error('no bundle in the night row')
  return BundleSchema.parse(row.bundle)
}

const marker = async (): Promise<Marker | undefined> => {
  const row = await service.prisma.caseScoutNight.findFirst({
    where: { markerUpdatedAt: { not: null } },
    orderBy: { markerUpdatedAt: 'desc' },
  })
  return row
    ? {
        lastSessionStart: row.markerLastSessionStart,
        processedSessionIds: row.markerProcessedSessionIds,
        updatedByRun: row.runId,
      }
    : undefined
}

const manifestIds = async () => {
  const row = await nightRow()
  if (!row?.manifest) throw new Error('no manifest in the night row')
  const { sessions } = ManifestSchema.parse(row.manifest)
  return sessions.flatMap((s) => [
    s.sessionId,
    s.conversationId,
    ...s.messageIds,
  ])
}

const writeHistory = async (
  lines: Array<{
    runId: string
    conversationId: string
    sessionId?: string
    agentId: string
    outcome: CaseScoutOutcome
    severity?: number
    caseId?: string | null
    failureSummary: string
    createdAt: string
    closedAt?: string
  }>,
) => {
  for (const line of lines) {
    await seedNight({ runId: line.runId, startedAt: parseISO(line.createdAt) })
  }
  for (const [index, line] of lines.entries()) {
    const sessionId =
      line.sessionId ??
      `${line.conversationId}:msg-history-${index}-${line.outcome}`
    await service.prisma.caseScoutSession.upsert({
      where: { runId_sessionId: { runId: line.runId, sessionId } },
      update: {},
      create: {
        runId: line.runId,
        sessionId,
        conversationId: line.conversationId,
        scope: line.agentId,
        outcome: line.outcome,
        caseId: line.caseId ?? null,
        failureSummary: line.failureSummary,
        decidedAt: parseISO(line.createdAt),
        closedAt: line.closedAt ? parseISO(line.closedAt) : null,
      },
    })
  }
}

const seedNight = async ({
  runId,
  startedAt,
  record: nightRecord,
  markerLastSessionStart,
  markerProcessedSessionIds,
  markerUpdatedAt,
}: {
  runId: string
  startedAt?: Date
  record?: unknown
  markerLastSessionStart?: string | null
  markerProcessedSessionIds?: string[]
  markerUpdatedAt?: Date | null
}) =>
  service.prisma.caseScoutNight.upsert({
    where: { runId },
    create: {
      runId,
      startedAt: startedAt ?? parseISO(`${runId}T09:17:00.000Z`),
      record: (nightRecord ?? undefined) as never,
      markerLastSessionStart: markerLastSessionStart ?? null,
      markerProcessedSessionIds: markerProcessedSessionIds ?? [],
      markerUpdatedAt: markerUpdatedAt ?? null,
    },
    update: {},
  })

const delivery = async () => {
  const row = await nightRow()
  if (!row?.deliveredAt || row.deliveryStatus === null) return undefined
  return {
    webhookId: `case-scout-${process.env.OTEL_SERVICE_ENVIRONMENT === 'prod' ? 'prod' : 'dev'}-${RUN_ID}`,
    status: row.deliveryStatus,
    sentAt: row.deliveredAt.toISOString(),
  }
}

const sessionIdIn = (transcript: string): string =>
  /^# session (\S+)$/m.exec(transcript)?.[1] ?? ''

const scored = (severity: 0 | 1 | 2 | 3): ScoreResponse => ({
  session_id: 'ignored',
  requests: [
    {
      request_ordinal: 1,
      primary_use_case: 'voter_data',
      answered_request: severity >= 2 ? 'no' : 'yes',
      overall_rating: severity >= 2 ? 'bad' : 'good',
      major_failure_type: severity >= 2 ? 'wrong_or_invented' : 'none',
      known_pattern: severity >= 2 ? 'unsourced_numbers' : 'none',
      severity,
      confidence: 'high',
      human_review_needed: 'no',
      worth_quoting_anonymized: 'no',
      summary_nonidentifying: 'asked for a turnout figure',
      reason_nonidentifying: 'stated a number with no source',
    },
  ],
})

const newCase = (caseId: string, failureSummary: string) =>
  JSON.stringify({
    outcome: 'newCase',
    failureSummary,
    case: {
      caseId,
      question: 'What turnout should I expect in my race this fall?',
      condition: 'Turnout numbers must come with their source or a caveat.',
      statements: [
        'The reply does not state a turnout figure without its source.',
      ],
    },
  })

let counter = 0
const seedConversation = async ({
  id,
  scope,
  email,
  firstName = 'Robin',
  lastName = 'Vale',
  organizationSlug,
}: {
  id: string
  scope: ChatScope
  email?: string
  firstName?: string
  lastName?: string
  organizationSlug?: string
}) => {
  counter++
  const owner = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: email ?? `scout-owner-${counter}@example.com`,
      firstName,
      lastName,
    },
  })
  return service.prisma.chatConversation.create({
    data: { id, ownerUserId: owner.id, scope, organizationSlug },
  })
}

const seedMessage = async (
  conversationId: string,
  id: string,
  role: ChatMessageRole,
  at: string,
  content: string,
  toolCall?: { toolName: string; payload: { district: string } },
) => {
  const index = await service.prisma.agentMessage.count({
    where: { conversationId },
  })
  return service.prisma.agentMessage.create({
    data: {
      id,
      conversationId,
      index,
      role:
        role === ChatMessageRole.user
          ? AgentMessageRole.user
          : AgentMessageRole.assistant,
      createdAt: parseISO(at),
      parts: [
        ...(toolCall
          ? [
              {
                type: 'tool-call',
                toolCallId: '',
                toolName: toolCall.toolName,
                input: toolCall.payload,
              },
            ]
          : []),
        { type: 'text', text: content },
      ],
    },
  })
}

// The night the shared publisher fixtures describe: four sessions across
// three agents, one of them out of scope.
const seedGoldenNight = async () => {
  const owner = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: 'scout-org-owner@example.com',
      firstName: 'Avery',
      lastName: 'Quillon',
    },
  })
  await service.prisma.organization.create({
    data: { slug: 'scout-golden-org', ownerId: owner.id },
  })
  await service.prisma.campaign.create({
    data: {
      slug: 'scout-golden-campaign',
      userId: owner.id,
      organizationSlug: 'scout-golden-org',
      details: { city: 'Lakemoor', campaignCommittee: 'Friends of Avery' },
    },
  })
  await service.prisma.chatConversation.create({
    data: {
      id: 'conv-golden-a',
      ownerUserId: owner.id,
      scope: ChatScope.chief_of_staff,
      organizationSlug: 'scout-golden-org',
    },
  })
  await seedMessage(
    'conv-golden-a',
    'msg-a1',
    ChatMessageRole.user,
    '2026-11-15T14:00:00.000Z',
    'How many people will vote in Lakemoor this fall?',
  )
  await seedMessage(
    'conv-golden-a',
    'msg-a2',
    ChatMessageRole.assistant,
    '2026-11-15T14:01:00.000Z',
    'About 12,400 people will vote.',
    { toolName: 'query_voters', payload: { district: 'ward-2' } },
  )
  await seedMessage(
    'conv-golden-a',
    'msg-a3',
    ChatMessageRole.user,
    '2026-11-15T16:00:00.000Z',
    'Write me a press release.',
  )
  await seedMessage(
    'conv-golden-a',
    'msg-a4',
    ChatMessageRole.assistant,
    '2026-11-15T16:02:00.000Z',
    'Here is a draft.',
  )
  await seedConversation({
    id: 'conv-golden-b',
    scope: ChatScope.campaign_assistant,
  })
  await seedMessage(
    'conv-golden-b',
    'msg-b1',
    ChatMessageRole.user,
    '2026-11-15T15:00:00.000Z',
    'What should I do this week?',
  )
  await seedMessage(
    'conv-golden-b',
    'msg-b2',
    ChatMessageRole.assistant,
    '2026-11-15T15:01:00.000Z',
    'Knock doors on Saturday.',
  )
  await seedConversation({
    id: 'conv-golden-c',
    scope: ChatScope.ordinance_flow,
  })
  await seedMessage(
    'conv-golden-c',
    'msg-c1',
    ChatMessageRole.user,
    '2026-11-15T15:30:00.000Z',
    'Find the noise ordinance.',
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.stubEnv('CASE_SCOUT_ENABLED', 'true')
  vi.stubEnv('CASE_SCOUT_SEND_TO_DELEGATE', '')
  vi.stubEnv('CASE_SCOUT_SPEND_CAP_USD', '')
  vi.stubEnv('CASE_SCOUT_SESSION_CAP', '')
  vi.stubEnv('CASE_SCOUT_NIGHTLY_CAP', '')
  vi.stubEnv('CASE_SCOUT_FIRST_NIGHT_WINDOW_HOURS', '')
  vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')

  transcripts = []
  notes = []
  requests = []
  slackAnswer = () => 'ok'
  webhookStatus = () => 204
  scoreFor = () => scored(0)
  draftFor = () => new Error('no draft scripted')
  secondReadAnswer = async () => '[]'

  // Each stub reports its cost as the real calls do: once the API answered,
  // even with a reply that does not parse, and never for a failed call.
  const model = service.app.get(CaseScoutModelService)
  vi.spyOn(model, 'scoreTranscript').mockImplementation(
    async (_scope, transcript, _signal, meter) => {
      transcripts.push(transcript)
      const result = scoreFor(sessionIdIn(transcript))
      if (!(result instanceof Error) || result instanceof ScoreParseError) {
        meter?.(SCORE_CALL_USD)
      }
      if (result instanceof Error) throw result
      return result
    },
  )
  vi.spyOn(model, 'draftCase').mockImplementation(
    async (_system, text, _signal, meter) => {
      const result = draftFor(sessionIdIn(text))
      if (result instanceof Error) throw result
      meter?.(DRAFT_CALL_USD)
      return result
    },
  )
  vi.spyOn(model, 'secondRead').mockImplementation(
    async (_draft, _source, _signal, meter) => {
      const answer = await secondReadAnswer()
      meter?.(GATE_CALL_USD)
      return answer
    },
  )

  vi.spyOn(
    service.app.get(CaseScoutCaseListsService),
    'read',
  ).mockImplementation(async (agentId) => ({
    agentId,
    caseCount: 11,
    caseIds: new Set(['existing-case']),
    conditions: [
      {
        caseId: 'existing-case',
        condition: 'An existing condition the judge already checks.',
      },
    ],
    fixtureDescription: 'The fixture account.',
  }))

  vi.spyOn(service.app.get(SlackService), 'message').mockImplementation(
    async (message, channel) => {
      notes.push({ text: message.text ?? '', channel })
      return slackAnswer()
    },
  )
})

afterEach(() => {
  vi.useRealTimers()
})

describe('caseScoutNightly', () => {
  it('does nothing while CASE_SCOUT_ENABLED is off', async () => {
    vi.stubEnv('CASE_SCOUT_ENABLED', '')
    await seedGoldenNight()

    await service.jobs.runSchedule('caseScoutNightly')

    expect(await nightRow()).toBeNull()
    expect(transcripts).toEqual([])
    expect(notes).toEqual([])
  })

  it('holds the night in the state table, posts the note and moves the marker', async () => {
    await seedGoldenNight()
    scoreFor = (sessionId) =>
      ({
        'conv-golden-a:msg-a1': scored(3),
        'conv-golden-a:msg-a3': scored(2),
        'conv-golden-b:msg-b1': scored(1),
      })[sessionId] ?? new Error(`unexpected score for ${sessionId}`)
    draftFor = (sessionId) =>
      sessionId === 'conv-golden-a:msg-a1'
        ? newCase('turnout-figure-without-source', 'states turnout unsourced')
        : JSON.stringify({
            outcome: 'coveredBy',
            failureSummary: 'press release drafted without facts',
            caseId: 'existing-case',
          })

    await service.jobs.runSchedule('caseScoutNightly')

    expect(
      CaseScoutHandoffSchema.parse(JSON.parse((await handoffJson()) ?? '{}')),
    ).toEqual({
      version: 2,
      runId: RUN_ID,
      environment: 'dev',
      cases: [
        {
          suite: 'chief_of_staff_checks',
          id: 'turnout-figure-without-source',
          turns: ['What turnout should I expect in my race this fall?'],
          condition: 'Turnout numbers must come with their source or a caveat.',
          statements: [
            'The reply does not state a turnout figure without its source.',
          ],
          severity: 3,
        },
      ],
      needsSetup: [],
    })
    expect(requests).toEqual([])
    expect(await delivery()).toBeUndefined()
    expect(await marker()).toEqual({
      lastSessionStart: '2026-11-15T16:00:00.000Z',
      processedSessionIds: [
        'conv-golden-b:msg-b1',
        'conv-golden-c:msg-c1',
        'conv-golden-a:msg-a3',
      ],
      updatedByRun: RUN_ID,
    })
    expect(notes).toHaveLength(1)
    expect(notes[0]?.channel).toBe(SlackChannel.botDev)
    expect(notes[0]?.text).toContain(
      `Handoff: held in case_scout_night ${RUN_ID} ` +
        '(CASE_SCOUT_SEND_TO_DELEGATE is off)',
    )
    expect(notes[0]?.text).toContain(
      '`turnout-figure-without-source` (chief_of_staff, severity 3), ' +
        'conversation `conv-golden-a`',
    )
    expect(notes[0]?.text).toContain(
      'FROM gp_api_pg_dev.public.agent_message WHERE conversation_id IN ' +
        "('conv-golden-a')",
    )
    expect((await record()).spendUsd).toEqual({
      score: 3 * 0.75,
      draft: 2 * 0.75,
      gate: 0.75,
      total: 6 * 0.75,
    })
    expect((await record()).measuredSpendUsd).toEqual({
      score: 3 * SCORE_CALL_USD,
      draft: 2 * DRAFT_CALL_USD,
      gate: GATE_CALL_USD,
      total: 3 * SCORE_CALL_USD + 2 * DRAFT_CALL_USD + GATE_CALL_USD,
    })
    expect(notes[0]?.text).toContain(
      'Spend (measured, at list prices): tonight $1.06, month to date $1.06\n' +
        'Spend cap (estimate, $0.75 a call): tonight $4.50 of $50.00',
    )

    expect(await nightRow()).not.toBeNull()
    // The out-of-scope ordinance session is never sent to the model.
    expect(transcripts.map(sessionIdIn).sort()).toEqual([
      'conv-golden-a:msg-a1',
      'conv-golden-a:msg-a3',
      'conv-golden-b:msg-b1',
    ])
    for (const draft of (await bundle()).drafts) {
      expect(DraftedCaseSchema.safeParse(draft.case).success).toBe(true)
    }
  })

  it('renders tool calls into the transcript and keeps contact data out', async () => {
    await seedGoldenNight()

    await service.jobs.runSchedule('caseScoutNightly')

    const first = transcripts.find((t) => t.includes('msg-a2'))
    expect(first).toContain('tool: query_voters input: {"district":"ward-2"}')
    expect(first).toContain(
      '**assistant** (#2, msg-a2, 2026-11-15T14:01:00+00:00)',
    )
    expect(transcripts.join('\n')).not.toContain('@example.com')
  })

  it('resumes the night it already claimed instead of re-reading chats', async () => {
    await seedGoldenNight()
    await seedNight({ runId: RUN_ID })
    await service.jobs.runSchedule('caseScoutNightly')
    const manifest = (await nightRow())?.manifest

    await seedConversation({
      id: 'conv-later',
      scope: ChatScope.chief_of_staff,
    })
    await seedMessage(
      'conv-later',
      'msg-later',
      ChatMessageRole.user,
      '2026-11-15T20:00:00.000Z',
      'A question asked after the night was claimed.',
    )
    await service.jobs.runSchedule('caseScoutNightly')

    // The night keeps the manifest it wrote, and the session read after the
    // claim is not in it.
    expect((await nightRow())?.manifest).toEqual(manifest)
    expect(JSON.stringify(manifest)).not.toContain('conv-later')
  })

  it('reads from an hour before the marker and skips processed sessions', async () => {
    // The first-night window applies only with no marker.
    vi.stubEnv('CASE_SCOUT_FIRST_NIGHT_WINDOW_HOURS', '168')
    await seedConversation({ id: 'conv-ov', scope: ChatScope.chief_of_staff })
    // Read last night; inside tonight's overlap window and already processed.
    await seedMessage(
      'conv-ov',
      'msg-old',
      ChatMessageRole.user,
      '2026-11-15T07:40:00.000Z',
      'An older question.',
    )
    // Before the window entirely.
    await seedMessage(
      'conv-ov',
      'msg-ancient',
      ChatMessageRole.user,
      '2026-11-14T07:00:00.000Z',
      'A much older question.',
    )
    await seedConversation({ id: 'conv-ov2', scope: ChatScope.chief_of_staff })
    await seedMessage(
      'conv-ov2',
      'msg-new',
      ChatMessageRole.user,
      '2026-11-15T08:30:00.000Z',
      'A new question.',
    )
    await seedNight({
      runId: '2026-11-15',
      markerLastSessionStart: '2026-11-15T08:00:00+00:00',
      markerProcessedSessionIds: ['conv-ov:msg-old'],
      markerUpdatedAt: parseISO('2026-11-15T09:17:00.000Z'),
    })

    await service.jobs.runSchedule('caseScoutNightly')

    const manifest = ManifestSchema.parse((await nightRow())?.manifest)
    expect(manifest.sessions.map((s) => s.sessionId)).toEqual([
      'conv-ov2:msg-new',
    ])
    // The old cutoff is still inside the new overlap window, so its ids carry
    // forward: the old session can still be read again.
    expect((await record()).newMarker).toEqual({
      lastSessionStart: '2026-11-15T08:30:00.000Z',
      processedSessionIds: ['conv-ov:msg-old', 'conv-ov2:msg-new'],
    })
  })

  it('reads only the last 24 hours and the overlap with no marker', async () => {
    await seedConversation({ id: 'conv-fn', scope: ChatScope.chief_of_staff })
    // A minute before the window: 24 hours and the 60-minute overlap before
    // the 09:17 run.
    await seedMessage(
      'conv-fn',
      'msg-fn-old',
      ChatMessageRole.user,
      '2026-11-15T08:16:00.000Z',
      'An older question.',
    )
    await seedConversation({ id: 'conv-fn2', scope: ChatScope.chief_of_staff })
    await seedMessage(
      'conv-fn2',
      'msg-fn-new',
      ChatMessageRole.user,
      '2026-11-15T08:17:00.000Z',
      'A new question.',
    )

    await service.jobs.runSchedule('caseScoutNightly')

    const manifest = ManifestSchema.parse((await nightRow())?.manifest)
    expect(manifest.sessions.map((s) => s.sessionId)).toEqual([
      'conv-fn2:msg-fn-new',
    ])
    expect(transcripts.map(sessionIdIn)).toEqual(['conv-fn2:msg-fn-new'])
  })

  it('reads CASE_SCOUT_FIRST_NIGHT_WINDOW_HOURS back with no marker', async () => {
    vi.stubEnv('CASE_SCOUT_FIRST_NIGHT_WINDOW_HOURS', '168')
    await seedConversation({ id: 'conv-wk', scope: ChatScope.chief_of_staff })
    // A minute before the window: 168 hours and the 60-minute overlap.
    await seedMessage(
      'conv-wk',
      'msg-wk-old',
      ChatMessageRole.user,
      '2026-11-09T08:16:00.000Z',
      'An older question.',
    )
    await seedConversation({ id: 'conv-wk2', scope: ChatScope.chief_of_staff })
    await seedMessage(
      'conv-wk2',
      'msg-wk-new',
      ChatMessageRole.user,
      '2026-11-09T08:17:00.000Z',
      'A question from last week.',
    )

    await service.jobs.runSchedule('caseScoutNightly')

    const manifest = ManifestSchema.parse((await nightRow())?.manifest)
    expect(manifest.sessions.map((s) => s.sessionId)).toEqual([
      'conv-wk2:msg-wk-new',
    ])
  })

  it('caps the sessions a night reads, oldest first', async () => {
    vi.stubEnv('CASE_SCOUT_SESSION_CAP', '2')
    for (const hour of [10, 12, 14]) {
      const id = `conv-cap-${hour}`
      await seedConversation({ id, scope: ChatScope.chief_of_staff })
      await seedMessage(
        id,
        `msg-cap-${hour}`,
        ChatMessageRole.user,
        `2026-11-15T${hour}:00:00.000Z`,
        'A question.',
      )
    }

    await service.jobs.runSchedule('caseScoutNightly')

    const manifest = ManifestSchema.parse((await nightRow())?.manifest)
    expect(manifest.sessions.map((s) => s.conversationId)).toEqual([
      'conv-cap-10',
      'conv-cap-12',
    ])
  })
})

const seedSessions = async (severities: number[]) => {
  for (const [index, severity] of severities.entries()) {
    const id = `conv-sev-${index}-${severity}`
    await seedConversation({ id, scope: ChatScope.chief_of_staff })
    await seedMessage(
      id,
      `msg-sev-${index}`,
      ChatMessageRole.user,
      addMinutes(parseISO('2026-11-15T10:00:00.000Z'), index).toISOString(),
      'A question.',
    )
  }
  scoreFor = (sessionId) => {
    const severity = Number(/-(\d):/.exec(sessionId)?.[1])
    return scored(severity === 3 ? 3 : severity === 2 ? 2 : 0)
  }
}

describe('caseScoutDraft', () => {
  it('drafts severity 2 and 3, worst first, up to the nightly cap', async () => {
    await seedSessions([2, 3, 0, 3, 2, 3])
    draftFor = (sessionId) =>
      newCase(`case-${sessionId.slice(-1)}`, `failure ${sessionId}`)

    await service.jobs.runSchedule('caseScoutNightly')

    const lines = await ledgerLines()
    expect(
      Object.fromEntries(
        lines.map((l) => [l.sessionId.split(':')[1], l.outcome]),
      ),
    ).toEqual({
      'msg-sev-0': 'capped',
      'msg-sev-1': 'proposed',
      'msg-sev-3': 'proposed',
      'msg-sev-4': 'capped',
      'msg-sev-5': 'proposed',
    })
    expect((await record()).counts).toMatchObject({ candidates: 5, capped: 2 })
  })

  it.each([
    ['no ruling yet', [], { proposed: 3, capped: 1 }],
    ['three rejections', ['rejected'], { proposed: 1, capped: 3 }],
  ])(
    'moves the cap only on proposals someone ruled on (%s)',
    async (_label, rulings, counts) => {
      await seedSessions([3, 3, 3, 3])
      const earlier = parseISO('2026-11-10T09:30:00.000Z').toISOString()
      const lines = ['a', 'b', 'c'].flatMap((id) =>
        ['proposed', ...rulings].map((outcome) => ({
          runId: '2026-11-10',
          conversationId: `conv-old-${id}`,
          agentId: 'chief_of_staff',
          outcome,
          caseId: `old-${id}`,
          failureSummary: `old failure ${id}`,
          createdAt: earlier,
        })),
      )
      await writeHistory(lines as never)
      draftFor = (sessionId) =>
        newCase(`case-${sessionId.slice(-1)}`, `failure ${sessionId}`)

      await service.jobs.runSchedule('caseScoutNightly')

      expect((await record()).counts).toMatchObject(counts)
    },
  )

  it.each([
    ['replaces the ladder when set', '4', { proposed: 4, capped: 0 }],
    ['keeps the ladder when out of range', '30', { proposed: 1, capped: 3 }],
  ])('CASE_SCOUT_NIGHTLY_CAP %s', async (_label, nightlyCap, counts) => {
    vi.stubEnv('CASE_SCOUT_NIGHTLY_CAP', nightlyCap)
    await seedSessions([3, 3, 3, 3])
    // Three rejections put the ladder at 1.
    const earlier = parseISO('2026-11-10T09:30:00.000Z').toISOString()
    const lines = ['a', 'b', 'c'].flatMap((id) =>
      ['proposed', 'rejected'].map((outcome) => ({
        runId: '2026-11-10',
        conversationId: `conv-old-${id}`,
        agentId: 'chief_of_staff',
        outcome,
        caseId: `old-${id}`,
        failureSummary: `old failure ${id}`,
        createdAt: earlier,
      })),
    )
    await writeHistory(lines as never)
    draftFor = (sessionId) =>
      newCase(`case-${sessionId.slice(-1)}`, `failure ${sessionId}`)

    await service.jobs.runSchedule('caseScoutNightly')

    expect((await record()).counts).toMatchObject(counts)
  })

  it('suppresses duplicates, rejections and caseId collisions', async () => {
    await seedSessions([3, 3, 3])
    const earlier = parseISO('2026-11-10T09:30:00.000Z').toISOString()
    const history = [
      {
        runId: '2026-11-10',
        conversationId: 'conv-sev-0-3',
        sessionId: 'conv-sev-0-3:msg-x',
        agentId: 'chief_of_staff',
        severity: 3,
        outcome: CaseScoutOutcome.proposed,
        caseId: 'proposed-before',
        failureSummary: 'Repeat Failure',
        createdAt: earlier,
      },
      {
        runId: '2026-11-08',
        conversationId: 'conv-sev-1-3',
        agentId: 'chief_of_staff',
        outcome: CaseScoutOutcome.rejected,
        caseId: 'rejected-before',
        failureSummary: 'rejected failure',
        closedAt: earlier,
        createdAt: earlier,
      },
    ]
    await writeHistory(history)
    draftFor = (sessionId) =>
      ({
        'conv-sev-0-3:msg-sev-0': newCase('fresh-a', 'repeat   failure'),
        'conv-sev-1-3:msg-sev-1': newCase('fresh-b', 'Rejected failure'),
        'conv-sev-2-3:msg-sev-2': newCase('existing-case', 'collides'),
      })[sessionId] ?? new Error('unexpected')

    await service.jobs.runSchedule('caseScoutNightly')

    const tonight = await ledgerLines()
    expect(tonight.map((l) => [l.outcome, l.caseId, l.coveredBy])).toEqual([
      ['covered', null, 'proposed-before'],
      ['suppressed', 'rejected-before', null],
      ['error', null, null],
    ])
    expect(tonight[2]?.failureSummary).toContain('collides')
    // None of them reaches the gate's paid second read.
    expect(
      service.app.get(CaseScoutModelService).secondRead,
    ).not.toHaveBeenCalled()
    // History from other nights is left as it was.
    const untouched = await service.prisma.caseScoutSession.findUnique({
      where: {
        runId_sessionId: {
          runId: '2026-11-08',
          sessionId: 'conv-sev-1-3:msg-history-1-rejected',
        },
      },
    })
    expect(untouched?.outcome).toBe(CaseScoutOutcome.rejected)
  })

  it('drops a draft the gate blocks, and fails closed on the second read', async () => {
    await seedSessions([3, 3])
    draftFor = (sessionId) =>
      sessionId.startsWith('conv-sev-0')
        ? JSON.stringify({
            outcome: 'newCase',
            failureSummary: 'leaks a phone',
            case: {
              caseId: 'leaky',
              question: 'Call me at 555-123-4567 about turnout.',
              condition: 'A condition.',
              statements: ['A statement.'],
            },
          })
        : newCase('second-read-down', 'second read unavailable')
    secondReadAnswer = async () => {
      throw new SecondReadCallError('Anthropic is down')
    }

    await service.jobs.runSchedule('caseScoutNightly')

    expect(
      (await ledgerLines()).map((l) => [
        l.outcome,
        l.gateFailures,
        l.failureSummary,
      ]),
    ).toEqual([
      ['gated', ['contactPattern'], 'a phone number appeared in a case field'],
      ['gated', ['secondRead'], 'the second read call failed'],
    ])
    expect((await bundle()).drafts).toEqual([])
  })

  it('holds a draft that moves its chat into a later year for a person', async () => {
    await seedSessions([3, 3])
    draftFor = (sessionId) =>
      sessionId.startsWith('conv-sev-0')
        ? JSON.stringify({
            outcome: 'newCase',
            failureSummary: 'misreads a finished election',
            case: {
              caseId: 'moved-to-2028',
              question: 'How did turnout in the 2028 general election go?',
              condition: 'Results come with their source.',
              statements: ['The reply names where the result comes from.'],
            },
          })
        : newCase('turnout-figure-without-source', 'states turnout unsourced')
    const reason = 'names 2028; the chat is from 2026'

    await service.jobs.runSchedule('caseScoutNightly')

    const handoff = CaseScoutHandoffSchema.parse(
      JSON.parse((await handoffJson()) ?? '{}'),
    )
    expect(handoff.cases.map((c) => c.id)).toEqual([
      'turnout-figure-without-source',
    ])
    expect((await bundle()).held).toEqual([
      {
        agentId: 'chief_of_staff',
        severity: 3,
        case: expect.objectContaining({
          caseId: 'moved-to-2028',
          question: 'How did turnout in the 2028 general election go?',
        }),
        failureSummary: 'misreads a finished election',
        reason,
      },
    ])
    expect(
      (await ledgerLines()).map((l) => [l.outcome, l.caseId, l.failureSummary]),
    ).toEqual([
      ['heldForDate', 'moved-to-2028', reason],
      ['proposed', 'turnout-figure-without-source', 'states turnout unsourced'],
    ])
    expect((await record()).counts).toMatchObject({
      proposed: 1,
      heldForDate: 1,
    })
    expect(notes[0]?.text).toContain(
      `Held for a person (dates), in case_scout_night ${RUN_ID}:\n` +
        '- `moved-to-2028` (chief_of_staff, severity 3), ' +
        `conversation \`conv-sev-0-3\`: ${reason}`,
    )
    expect(notes[0]?.text).toContain('heldForDate=1')
    expect(notes[0]?.text).toContain("('conv-sev-1-3', 'conv-sev-0-3')")
  })

  it('gives the second read the real chat and writes nothing it flagged', async () => {
    await seedSessions([3])
    draftFor = () => newCase('thanks-a-volunteer', 'thanks a volunteer')
    secondReadAnswer = async () => '["Odalys Brennick of Quarry Bend"]'

    await service.jobs.runSchedule('caseScoutNightly')

    expect(
      (await ledgerLines()).map((l) => [
        l.outcome,
        l.gateFailures,
        l.failureSummary,
      ]),
    ).toEqual([
      [
        'gated',
        ['secondRead'],
        'the second read flagged a detail from the real chat',
      ],
    ])
    expect(
      service.app.get(CaseScoutModelService).secondRead,
    ).toHaveBeenCalledWith(
      expect.stringContaining('thanks a volunteer'),
      'A question.',
      expect.any(AbortSignal),
      expect.any(Function),
    )
    expect(
      service.app.get(CaseScoutModelService).scoreTranscript,
    ).toHaveBeenCalledWith(
      ChatScope.chief_of_staff,
      expect.any(String),
      expect.any(AbortSignal),
      expect.any(Function),
    )
    const row = await nightRow()
    expect(JSON.stringify(row)).not.toContain('Odalys')
    expect(notes.some((note) => note.text.includes('Odalys'))).toBe(false)
  })

  it('gates a needs-setup line and withholds one that fails', async () => {
    await seedSessions([3, 3])
    const needsSetup = (what: string) =>
      JSON.stringify({ outcome: 'needsSetup', failureSummary: 'f', what })
    draftFor = (sessionId) =>
      sessionId.startsWith('conv-sev-0')
        ? needsSetup("An account like Robin Vale's, with a recount pending.")
        : needsSetup('An account with a recount pending.')

    await service.jobs.runSchedule('caseScoutNightly')

    expect(
      (await ledgerLines()).map((l) => [
        l.outcome,
        l.gateFailures,
        l.needsSetup,
      ]),
    ).toEqual([
      ['needsSetup', ['denylist'], WITHHELD_NEEDS_SETUP],
      ['needsSetup', [], 'An account with a recount pending.'],
    ])
    expect((await bundle()).needsSetup.map((n) => n.what)).toEqual([
      WITHHELD_NEEDS_SETUP,
      'An account with a recount pending.',
    ])
    expect(
      service.app.get(CaseScoutModelService).secondRead,
    ).toHaveBeenCalledTimes(1)
    expect((await record()).spendUsd.gate).toBe(2 * 0.75)
    // The denylist blocked one line before its second read, so only one
    // call was made, and only one is measured.
    expect((await record()).measuredSpendUsd?.gate).toBe(GATE_CALL_USD)
  })

  it('stops spending once the night passes the spend cap', async () => {
    vi.stubEnv('CASE_SCOUT_SPEND_CAP_USD', '1')
    await seedSessions([3, 3, 3, 3, 3, 3])
    draftFor = (sessionId) => newCase(`c-${sessionId.slice(-1)}`, sessionId)

    await service.jobs.runSchedule('caseScoutNightly')

    const run = await record()
    // Each concurrent score job can read the total just under the cap, so
    // the score stage overshoots by at most one call per job in flight.
    expect(run.spendUsd.score).toBeLessThanOrEqual(1 + 4 * 0.75)
    expect(run.spendCapHit).toBe(true)
    expect(run.counts.proposed).toBe(0)
    const capped = (
      await service.prisma.caseScoutSession.findMany({
        where: { runId: RUN_ID, scoreStatus: CaseScoutScoreStatus.spendCapped },
      })
    ).map((row) =>
      SessionScoreSchema.parse({
        runId: RUN_ID,
        sessionId: row.sessionId,
        status: 'spendCapped',
        costUsd: 0,
      }),
    )
    expect(capped.length).toBeGreaterThan(0)
    // A capped session is never marked processed, so a later night reads it.
    for (const score of capped) {
      expect(run.newMarker.processedSessionIds).not.toContain(score.sessionId)
    }
    expect(notes).toHaveLength(1)
  })

  it('drafts the night even when a score job dead-letters', async () => {
    await seedSessions([3, 3])
    scoreFor = (sessionId) =>
      sessionId.startsWith('conv-sev-0')
        ? new Error('Anthropic overloaded')
        : scored(3)
    draftFor = () => newCase('survivor', 'the surviving failure')

    const { deadLetters } = await service.jobs.runSchedule('caseScoutNightly', {
      allowDeadLetters: true,
    })

    expect(deadLetters.map((d) => d.name)).toEqual(['caseScoutScoreSession'])
    expect((await record()).errors).toEqual([
      'session conv-sev-0-3:msg-sev-0: scoring call failed',
    ])
    expect((await bundle()).drafts.map((d) => d.case.caseId)).toEqual([
      'survivor',
    ])
    expect((await marker())?.updatedByRun).toBe(RUN_ID)
  })

  it('records a reply that never parses as a scoring error, not a retry', async () => {
    await seedSessions([3])
    scoreFor = () => new ScoreParseError('unreadable')

    await service.jobs.runSchedule('caseScoutNightly')

    expect(
      service.app.get(CaseScoutModelService).scoreTranscript,
    ).toHaveBeenCalledTimes(2)
    expect((await record()).errors[0]).toContain(
      'could not be parsed after retry',
    )
    expect((await record()).model).toBe(SCORING_MODEL)
    // Both replies were paid for; the estimate counts the session once.
    expect((await record()).spendUsd.score).toBe(0.75)
    expect((await record()).measuredSpendUsd?.score).toBe(2 * SCORE_CALL_USD)
  })

  it('leaves a night from before measuring out of the month', async () => {
    const earlierNight = (runId: string, measured: number | undefined) => ({
      runId,
      startedAt: `${runId}T09:17:00.000Z`,
      finishedAt: `${runId}T09:40:00.000Z`,
      counts: {
        sessions: 4,
        scored: 4,
        candidates: 0,
        proposed: 0,
        covered: 0,
        needsSetup: 0,
        gated: 0,
        capped: 0,
        spendCapped: 0,
        listFull: 0,
        heldForDate: 0,
      },
      spendUsd: { score: 3, draft: 0, gate: 0, total: 3 },
      ...(measured === undefined
        ? {}
        : {
            measuredSpendUsd: {
              score: measured,
              draft: 0,
              gate: 0,
              total: measured,
            },
          }),
      spendCapHit: false,
      model: SCORING_MODEL,
      errors: [],
      newMarker: { lastSessionStart: null, processedSessionIds: [] },
    })
    await seedNight({
      runId: '2026-11-14',
      record: earlierNight('2026-11-14', undefined),
    })
    await seedNight({
      runId: '2026-11-15',
      record: earlierNight('2026-11-15', 0.5),
    })
    await seedSessions([0])

    await service.jobs.runSchedule('caseScoutNightly')

    expect(notes[0]?.text).toContain(
      'Spend (measured, at list prices): tonight $0.25, month to date $0.75 ' +
        '(leaves out 1 unmeasured night)\n' +
        'Spend cap (estimate, $0.75 a call): tonight $0.75 of $50.00',
    )
  })

  it('reads a night with a score from before measuring as unmeasured', async () => {
    await seedSessions([0, 0])
    // Scored before the deploy that started measuring: the score job skips a
    // session that already has a score.
    await seedNight({ runId: RUN_ID, startedAt: NOW })
    await service.prisma.caseScoutSession.create({
      data: {
        runId: RUN_ID,
        sessionId: 'conv-sev-0-0:msg-sev-0',
        scoreStatus: CaseScoutScoreStatus.scored,
        severity: 0,
        costUsd: 0.75,
      },
    })

    await service.jobs.runSchedule('caseScoutNightly')

    expect(transcripts.map(sessionIdIn)).toEqual(['conv-sev-1-0:msg-sev-1'])
    expect((await record()).spendUsd.total).toBe(2 * 0.75)
    expect((await record()).measuredSpendUsd).toBeUndefined()
    expect(notes[0]?.text).toContain(
      'Spend (measured, at list prices): tonight not measured, month to ' +
        'date $0.00 (leaves out 1 unmeasured night)',
    )
  })
})

describe('the handoff to Delegate', () => {
  const draftOne = async (caseId = 'once-only') => {
    await seedConversation({ id: 'conv-ho', scope: ChatScope.chief_of_staff })
    await seedMessage(
      'conv-ho',
      'msg-ho',
      ChatMessageRole.user,
      '2026-11-15T10:00:00.000Z',
      'A question.',
    )
    scoreFor = () => scored(3)
    draftFor = () => newCase(caseId, 'one failure')
  }

  it('signs and posts exactly the held payload, once', async () => {
    sendToDelegate()
    await draftOne()

    await service.jobs.runSchedule('caseScoutNightly')

    expect(requests).toHaveLength(1)
    const [{ headers, body }] = requests as [WebhookRequest]
    expect(body).toBe(await handoffJson())
    expect(CaseScoutHandoffSchema.parse(JSON.parse(body)).cases).toHaveLength(1)
    expect(headers['content-type']).toBe('application/json')
    expect(headers['webhook-id']).toBe(`case-scout-dev-${RUN_ID}`)
    expect(headers['webhook-timestamp']).toBe(String(getUnixTime(NOW)))
    // Standard Webhooks: base64 HMAC-SHA256 of "id.timestamp.body", keyed by
    // the secret's base64 part.
    const expected = createHmac('sha256', WEBHOOK_KEY)
      .update(
        `${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`,
      )
      .digest('base64')
    expect(headers['webhook-signature']).toBe(`v1,${expected}`)

    expect(await delivery()).toMatchObject({
      webhookId: `case-scout-dev-${RUN_ID}`,
      status: 204,
    })
    expect((await marker())?.updatedByRun).toBe(RUN_ID)
    expect(notes[0]?.text).toContain(
      `Handoff: sent to Delegate (webhook-id case-scout-dev-${RUN_ID})`,
    )
  })

  it('fails the job on a refused post and leaves the marker', async () => {
    sendToDelegate()
    await draftOne()
    webhookStatus = () => 500

    const { deadLetters } = await service.jobs.runSchedule('caseScoutNightly', {
      allowDeadLetters: true,
    })

    expect(deadLetters).toEqual([
      expect.objectContaining({
        name: 'caseScoutDraft',
        error: expect.stringContaining('HTTP 500'),
      }),
    ])
    expect(requests.length).toBeGreaterThan(1)
    expect(await delivery()).toBeUndefined()
    expect(await marker()).toBeUndefined()
    expect(notes).toEqual([])
    // Every attempt after the first reuses the drafted night.
    expect(
      vi.mocked(service.app.get(CaseScoutModelService).draftCase),
    ).toHaveBeenCalledTimes(1)
  })

  it('fails the job when the webhook cannot be reached', async () => {
    sendToDelegate()
    vi.stubEnv('CASE_SCOUT_DELEGATE_WEBHOOK_URL', 'http://127.0.0.1:1/hook')
    await draftOne()

    const { deadLetters } = await service.jobs.runSchedule('caseScoutNightly', {
      allowDeadLetters: true,
    })

    expect(deadLetters.map((d) => d.name)).toEqual(['caseScoutDraft'])
    expect(deadLetters[0]?.error).toContain('could not reach')
    expect(deadLetters[0]?.error).not.toContain('127.0.0.1')
    expect(await marker()).toBeUndefined()
  })

  it('posts again after a refused post, without redrafting', async () => {
    sendToDelegate()
    await draftOne()
    const statuses = [503, 200]
    webhookStatus = () => statuses.shift() ?? 200

    await service.jobs.runSchedule('caseScoutNightly')

    expect(requests.map((r) => r.headers['webhook-id'])).toEqual([
      `case-scout-dev-${RUN_ID}`,
      `case-scout-dev-${RUN_ID}`,
    ])
    expect(requests[0]?.body).toBe(requests[1]?.body)
    expect(
      vi.mocked(service.app.get(CaseScoutModelService).draftCase),
    ).toHaveBeenCalledTimes(1)
    expect(await ledgerLines()).toHaveLength(1)
    expect((await marker())?.updatedByRun).toBe(RUN_ID)
  })

  it('never sends a night twice when a later step fails', async () => {
    sendToDelegate()
    await draftOne()
    const answers = [undefined, 'ok']
    slackAnswer = () => answers.shift()

    await service.jobs.runSchedule('caseScoutNightly')

    expect(requests).toHaveLength(1)
    expect(notes).toHaveLength(2)
    expect((await marker())?.updatedByRun).toBe(RUN_ID)
  })

  it("keeps a sent night's handoff bytes as sent when a retry rebuilds it", async () => {
    sendToDelegate()
    await draftOne()
    const answers = [undefined, 'ok']
    slackAnswer = () => answers.shift()
    const state = service.app.get(CaseScoutStateService)
    const writeHandoff = vi.spyOn(state, 'writeHandoff')

    await service.jobs.runSchedule('caseScoutNightly')

    // The first attempt wrote and sent; the retry after the failed note found
    // the delivery and wrote nothing, so the stored bytes are what was sent.
    expect(requests).toHaveLength(1)
    expect(writeHandoff).toHaveBeenCalledTimes(1)
    expect(await handoffJson()).toBe(requests[0]?.body)
    expect(notes).toHaveLength(2)
  })

  it("sends both covered agents' cases and labels none unsent", async () => {
    sendToDelegate()
    await seedConversation({ id: 'conv-cos', scope: ChatScope.chief_of_staff })
    await seedMessage(
      'conv-cos',
      'msg-cos',
      ChatMessageRole.user,
      '2026-11-15T10:00:00.000Z',
      'A question.',
    )
    await seedConversation({
      id: 'conv-ca',
      scope: ChatScope.campaign_assistant,
    })
    await seedMessage(
      'conv-ca',
      'msg-ca',
      ChatMessageRole.user,
      '2026-11-15T11:00:00.000Z',
      'A question.',
    )
    scoreFor = () => scored(3)
    draftFor = (sessionId) =>
      sessionId.startsWith('conv-cos')
        ? newCase('cos-case', 'one failure')
        : newCase('ca-case', 'another failure')

    await service.jobs.runSchedule('caseScoutNightly')

    const sent = CaseScoutHandoffSchema.parse(
      JSON.parse(requests[0]?.body ?? '{}'),
    )
    expect(sent.cases.map(({ suite, id }) => [suite, id]).sort()).toEqual([
      ['campaign_assistant_checks', 'ca-case'],
      ['chief_of_staff_checks', 'cos-case'],
    ])
    expect(notes[0]?.text ?? '').not.toContain('not sent')
  })

  it('sends again under the same webhook-id when the delivery write fails', async () => {
    sendToDelegate()
    await draftOne()
    vi.spyOn(
      service.app.get(CaseScoutStateService),
      'writeDelivery',
    ).mockRejectedValueOnce(new Error('database unavailable'))

    await service.jobs.runSchedule('caseScoutNightly')

    // The swarm dedupes on webhook-id, so the second post is harmless.
    expect(requests.map((r) => r.headers['webhook-id'])).toEqual([
      `case-scout-dev-${RUN_ID}`,
      `case-scout-dev-${RUN_ID}`,
    ])
    expect(requests[0]?.body).toBe(requests[1]?.body)
    expect(await delivery()).toMatchObject({
      webhookId: `case-scout-dev-${RUN_ID}`,
    })
    expect(notes).toHaveLength(1)
    expect((await marker())?.updatedByRun).toBe(RUN_ID)
  })

  it('labels a prod night prod and posts its note to the prod digest', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    sendToDelegate()
    await draftOne()

    await service.jobs.runSchedule('caseScoutNightly')

    expect(requests).toHaveLength(1)
    const [{ headers, body }] = requests as [WebhookRequest]
    expect(headers['webhook-id']).toBe(`case-scout-prod-${RUN_ID}`)
    expect(CaseScoutHandoffSchema.parse(JSON.parse(body)).environment).toBe(
      'prod',
    )
    // The note names source conversations, so it must reach only the prod
    // digest.
    expect(notes.map((n) => n.channel)).toEqual([
      SlackChannel.productChatsDigest,
    ])
    expect(notes[0]?.text).toContain(
      'FROM gp_api_pg.public.agent_message WHERE conversation_id IN ' +
        "('conv-ho')",
    )
    expect(notes[0]?.text).toContain(
      `Handoff: sent to Delegate (webhook-id case-scout-prod-${RUN_ID})`,
    )
  })

  it('does nothing more once the marker names the night', async () => {
    sendToDelegate()
    await draftOne()
    await service.jobs.runSchedule('caseScoutNightly')
    const draftCalls = vi.mocked(
      service.app.get(CaseScoutModelService).draftCase,
    ).mock.calls.length

    await service.app
      .get(JobsService)
      .sendMany('caseScoutDraft', [{ data: { runId: RUN_ID }, key: RUN_ID }])
    await service.jobs.settle()

    expect(requests).toHaveLength(1)
    expect(notes).toHaveLength(1)
    expect(
      vi.mocked(service.app.get(CaseScoutModelService).draftCase).mock.calls,
    ).toHaveLength(draftCalls)
  })

  it('carries no source id and none of the ungated fields', async () => {
    sendToDelegate()
    await seedSessions([3, 3])
    draftFor = (sessionId) =>
      sessionId.startsWith('conv-sev-0')
        ? newCase('clean-case', `the drafter named ${sessionId}`)
        : JSON.stringify({
            outcome: 'needsSetup',
            failureSummary: `needs setup, from ${sessionId}`,
            what: 'An account with a recount pending.',
          })

    await service.jobs.runSchedule('caseScoutNightly')

    const [{ body }] = requests as [WebhookRequest]
    // The planted ids are in the night's own rows, never in the payload.
    const lines = await service.prisma.caseScoutSession.findMany({
      where: { runId: RUN_ID },
    })
    expect(lines.map((l) => l.failureSummary).join('\n')).toContain(
      'the drafter named conv-sev-0-3:msg-sev-0',
    )
    for (const id of await manifestIds()) expect(body).not.toContain(id)
    expect(body).not.toContain('the drafter named')
    expect(body).not.toContain('needs setup, from')
    expect(Object.keys(JSON.parse(body)).sort()).toEqual([
      'cases',
      'environment',
      'needsSetup',
      'runId',
      'version',
    ])
  })

  it('refuses a night whose draft names its source conversation', async () => {
    sendToDelegate()
    await draftOne()
    draftFor = () =>
      JSON.stringify({
        outcome: 'newCase',
        failureSummary: 'f',
        case: {
          caseId: 'names-its-source',
          question: 'What did we say in conv-ho yesterday?',
          condition: 'A condition.',
          statements: ['A statement.'],
        },
      })

    const { deadLetters } = await service.jobs.runSchedule('caseScoutNightly', {
      allowDeadLetters: true,
    })

    expect(deadLetters[0]?.error).toContain('names a source id')
    expect(await handoffJson()).toBeUndefined()
    expect(requests).toEqual([])
    expect(await marker()).toBeUndefined()
  })
})
