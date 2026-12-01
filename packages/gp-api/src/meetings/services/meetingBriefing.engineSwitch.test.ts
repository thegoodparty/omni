import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  MeetingResourceLocationType,
  UserAgendaSource,
} from '../../generated/prisma'
import { useTestService } from '@/test-service'
import { meetingBriefingAgent } from '../meetingBriefingAgent/meetingBriefing.agent'
import { JobsService } from '@/jobs/jobs.service'
import { AgentsService } from '@/agents/agents.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
// Imported after useTestService: analytics.service sits on a circular import
// chain and must not be the first app-graph module evaluated.
import { MeetingBriefingsService } from './meetingBriefings.service'

// meeting_briefing's migration off the PMF Engine
// (docs/adr/2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md). The
// proof the judge suite cannot give is here: a revert of the switch has to be a
// working rollback, so every reader that asks "which run does this office
// already have" has to see BOTH engines' tables, and the briefing an AgentRun
// writes has to be the same row a PMF Engine run writes.
const service = useTestService({ jobs: true })

const BRIEFING = 'meeting_briefing'
const SCHEDULE = 'meeting_schedule'

const seedOrg = async (orgSlug: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `campaign-${orgSlug}`,
      organizationSlug: orgSlug,
      details: {},
    },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: orgSlug, userId: service.user.id },
  })
}

const mockS3 = (files: Record<string, string> = {}) => {
  const s3 = service.app.get(S3Service)
  vi.spyOn(s3, 'getFile').mockImplementation(async (_bucket, key) => files[key])
  const upload = vi
    .spyOn(s3, 'uploadFile')
    .mockResolvedValue('https://s3.example/object')
  return { s3, upload }
}

const serveContext = () =>
  vi
    .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
    .mockResolvedValue({
      state: 'MN',
      positionName: 'City Council',
    })

const READY_ARTIFACT = (meetingDate: string) => ({
  experiment_id: 'meeting_briefing',
  briefing_type: 'city_council_meeting',
  briefing_status: 'briefing_ready',
  generated_at: '2026-07-15T00:00:00.000Z',
  official_name: 'Rowan Ledbetter',
  meeting_name: 'City Council',
  location: 'City Hall',
  meeting_date: meetingDate,
  meeting_time: '19:00',
  meeting_timezone: 'America/Chicago',
  estimated_read_minutes: 1,
  executive_summary: { lead_in: 'One item.', items: [] },
  run_metadata: {
    agenda_packet_url: null,
    discovered_agenda_location: 'https://city.gov/agendas',
    agenda_availability: 'full_packet',
    packet_stated_meeting_date: meetingDate,
    packet_date_verification: 'matched',
    source_bundle_retrieved_at: '2026-07-15T00:00:00.000Z',
    run_decisions: [],
  },
  items: [
    {
      id: 'item_001',
      item_number: '1',
      title: 'Budget amendment',
      tier: 'featured',
      vote_required: true,
      tier_reason: ['vote_required'],
      display: {
        summary: 'Vote on the amendment.',
        constituent_sentiment: null,
        recent_news: null,
        budget_impact: null,
        talking_points: [
          { text: 'Ask staff.', why: 'It is not in the packet.' },
        ],
      },
      research: {
        raw_context: [
          {
            chunk_id: 'item_001_p001',
            item_id: 'item_001',
            item_title: 'Budget amendment',
            tier: 'featured',
            source_id: 'src-1',
            pages: [1],
            text: 'The amendment appropriates $100.',
          },
        ],
        full_treatment: null,
      },
    },
  ],
  claims: [
    {
      claim_id: 'claim_001',
      item_id: 'item_001',
      section: 'overview',
      claim_text: 'The amendment appropriates $100.',
      claim_type: 'budget_number',
      claim_weight: 'high',
      source_extracts: ['The amendment appropriates $100.'],
      source_ids: ['src-1'],
      required_source_type: 'agenda_packet',
      route_if_unsupported: 'block_release',
    },
  ],
  sources: [
    {
      id: 'src-1',
      name: 'Agenda packet',
      url: 'https://city.gov/packet.pdf',
      source_type: 'agenda_packet',
      retrieved_at: '2026-07-15T00:00:00.000Z',
      retrieved_text_or_snapshot: 'The amendment appropriates $100.',
    },
  ],
  required_data_points: [],
  disclosure:
    'This briefing was generated with AI assistance and may contain errors. ' +
    'Inferred or synthesized content represents model-generated interpretation, ' +
    'not verified fact. Constituent sentiment data, where present, reflects ' +
    'modeled estimates for constituents in that jurisdiction.',
})

const PLACEHOLDER_ARTIFACT = (meetingDate: string) => ({
  ...READY_ARTIFACT(meetingDate),
  briefing_status: 'awaiting_agenda',
  meeting_time: '',
  meeting_timezone: '',
  items: [
    {
      id: 'item_001',
      item_number: null,
      title: 'Agenda not yet published',
      tier: 'standard',
      vote_required: false,
      tier_reason: ['placeholder'],
      display: {
        summary: 'The agenda has not been published yet.',
        constituent_sentiment: null,
        recent_news: null,
        budget_impact: null,
        talking_points: null,
      },
      research: {
        raw_context: [
          {
            chunk_id: 'item_001_p001',
            item_id: 'item_001',
            item_title: 'Agenda not yet published',
            tier: 'standard',
            source_id: 'src-1',
            pages: [1],
            text: 'The calendar lists the meeting with no packet link.',
          },
        ],
        full_treatment: null,
      },
    },
  ],
  claims: [],
  run_metadata: {
    ...READY_ARTIFACT(meetingDate).run_metadata,
    agenda_availability: 'not_published',
    packet_stated_meeting_date: null,
    packet_date_verification: 'unavailable',
    run_decisions: [
      {
        timestamp: '2026-07-15T00:00:00.000Z',
        decision: 'channel_0_confirmed_no_agenda_yet',
        reason: 'the index listed the meeting with no packet link',
      },
    ],
  },
})

const seedAgentRun = async (
  orgSlug: string,
  meetingDate: string,
  status: AgentRunStatus = AgentRunStatus.completed,
) =>
  service.prisma.agentRun.create({
    data: {
      agentName: BRIEFING,
      organizationSlug: orgSlug,
      status,
      manifest: {},
      shapeHash: 'hash',
      input: {
        organizationSlug: orgSlug,
        officialName: 'Rowan Ledbetter',
        state: 'MN',
        meetingDate,
        positionName: 'City Council',
      },
    },
  })

const seedExperimentRun = async (
  orgSlug: string,
  meetingDate: string,
  status: ExperimentRunStatus = ExperimentRunStatus.COMPLETED,
) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: BRIEFING,
      status,
      params: { meetingDate },
    },
  })

beforeEach(async () => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { metaData: { lastVisited: Date.now() } },
  })
  vi.stubEnv('MEETING_PIPELINE_BUCKET', 'meeting-pipeline-test')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

// A completed schedule for the org, so the imminence gate lets a briefing
// dispatch reach the engine choice.
const seedSchedule = async (orgSlug: string) => {
  await service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey: `schedule-${orgSlug}.json`,
    },
  })
  mockS3({
    [`schedule-${orgSlug}.json`]: JSON.stringify({
      status: 'found',
      rrule: 'FREQ=DAILY',
      time: '23:59',
      timezone: 'America/Chicago',
      duration_minutes: 120,
      meeting_name: 'City Council',
      location: 'City Hall',
      sources: [],
      generated_at: '2026-07-01T00:00:00.000Z',
      human: 'Daily',
    }),
  })
}

describe('meeting_briefing dispatch switch', () => {
  it('dispatches on gp-api when the switch names it', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    const orgSlug = `switch-on-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    serveContext()
    await seedSchedule(orgSlug)
    const agentsRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'agent-run-1' })
    const pmfDispatch = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    const dispatched = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(dispatched).toEqual({ dispatched: true })
    expect(agentsRun).toHaveBeenCalledWith(
      BRIEFING,
      expect.objectContaining({
        organizationSlug: orgSlug,
        officialName: expect.any(String),
        state: 'MN',
        meetingDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
    expect(pmfDispatch).not.toHaveBeenCalled()
  })

  it('dispatches to the PMF Engine when the switch leaves it out', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const orgSlug = `switch-off-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    serveContext()
    await seedSchedule(orgSlug)
    const agentsRun = vi.spyOn(service.app.get(AgentsService), 'run')
    const pmfDispatch = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'pmf-run-1' } as never)

    const dispatched = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(dispatched).toEqual({ dispatched: true })
    expect(pmfDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: BRIEFING, organizationSlug: orgSlug }),
    )
    expect(agentsRun).not.toHaveBeenCalled()
  })

  it('pastes the URL onto a run created atomically with its upload binding', async () => {
    // The real path, not a mock of the entry point: gp-api's engine creates the
    // run and enqueues it through the finalize transaction
    // (`runInTransaction`), so the upload row and the run that reads it cannot
    // be committed apart. Mocking `run` here would assert a method the code no
    // longer calls and prove nothing about the binding.
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    const orgSlug = `switch-url-${Date.now()}`
    await seedOrg(orgSlug)
    serveContext()
    mockS3()
    // The job insert happens inside the transaction too; settled here so the
    // assertion is about what the dispatch wrote, not what a worker did.
    vi.spyOn(JobsService.prototype, 'send').mockResolvedValue('job-1')

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'URL', sourceUrl: 'https://city.gov/packet.pdf' },
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(201)
    const created = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: BRIEFING },
    })
    // The run the API returned is the run it created, and its input is the
    // pasted URL exactly as the official gave it.
    expect(result.data).toMatchObject({ experimentRunId: created.id })
    expect(created.input).toMatchObject({
      agendaPacketUrl: 'https://city.gov/packet.pdf',
      meetingDate: '2026-07-15',
      organizationSlug: orgSlug,
    })
    // Compacted the same way the PMF branch compacts it: no upload envelope,
    // because a URL is the document here.
    expect(created.input).not.toHaveProperty('_input_files')

    const upload = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOffice: { organizationSlug: orgSlug } },
    })
    expect(upload.agentRunId).toBe(created.id)
    expect(upload.experimentRunId).toBeNull()
    expect(upload.sourceUrl).toBe('https://city.gov/packet.pdf')
    // The binding is a submission, not the slot row: minted here and stable.
    expect(upload.submissionId).not.toBeNull()
  })

  it('binds the run to the submission inside the finalize transaction', async () => {
    // The atomicity claim, stated as an observable: the row the transaction
    // wrote and the run it started name each other, and no state exists in
    // which one was committed without the other. A disjunction of the two
    // facts is what a raced implementation would also pass, so this asserts
    // the exact pairing plus the claim only the winner can make.
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    const orgSlug = `switch-atomic-${Date.now()}`
    await seedOrg(orgSlug)
    serveContext()
    mockS3()
    vi.spyOn(JobsService.prototype, 'send').mockResolvedValue('job-1')

    const first = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'URL', sourceUrl: 'https://city.gov/first.pdf' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    const firstUpload = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOffice: { organizationSlug: orgSlug } },
    })
    const firstRunId = first.data.experimentRunId

    // A second submission for the same slot replaces the whole row, including
    // its submission id, and binds the new run.
    const second = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'URL', sourceUrl: 'https://city.gov/second.pdf' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    const secondUpload = await service.prisma.userAgendaUpload.findFirstOrThrow(
      {
        where: { electedOffice: { organizationSlug: orgSlug } },
      },
    )

    expect(second.data.experimentRunId).not.toBe(firstRunId)
    expect(secondUpload.agentRunId).toBe(second.data.experimentRunId)
    expect(secondUpload.submissionId).not.toBe(firstUpload.submissionId)
    // One row per slot, so there is no orphan pointer to the superseded run.
    expect(
      await service.prisma.userAgendaUpload.count({
        where: { electedOffice: { organizationSlug: orgSlug } },
      }),
    ).toBe(1)
  })
})

describe('a test-user or test-mode organization is refused on the native engine', () => {
  // `AgentsService.run` does not refuse these orgs; the meetings guards do, in
  // three places — `startUserAgendaRun` (cron, manual, URL paste) returns
  // undefined, `resolveUserAgendaDispatch` (upload, finalize) throws, and
  // `startScheduleRun` has its own copy of the check because the schedule has a
  // separate dispatcher. A regression in any of them starts paid agent runs for
  // test orgs, and no other test would notice.
  beforeEach(() => {
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const testModeOrg = async (orgSlug: string) => {
    const eo = await seedOrg(orgSlug)
    await service.prisma.organization.update({
      where: { slug: orgSlug },
      data: { testModeCreatedAt: new Date() },
    })
    return eo
  }

  it('does not dispatch a manual briefing for a test-mode org', async () => {
    const orgSlug = `guard-manual-${Date.now()}`
    const eo = await testModeOrg(orgSlug)
    serveContext()
    await seedSchedule(orgSlug)
    const agentsRun = vi.spyOn(service.app.get(AgentsService), 'run')

    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result).toEqual({ dispatched: false })
    expect(agentsRun).not.toHaveBeenCalled()
  })

  it('does not dispatch an automatic briefing for a test-mode org', async () => {
    // The cron's own path, through the shared eligibility function.
    const orgSlug = `guard-auto-${Date.now()}`
    const eo = await testModeOrg(orgSlug)
    serveContext()
    await seedSchedule(orgSlug)
    const agentsRun = vi.spyOn(service.app.get(AgentsService), 'run')

    const outcome = await service.app
      .get(MeetingBriefingsService)
      .dispatchBriefingIfDue(eo)

    expect(outcome.dispatched).toBe(false)
    expect(agentsRun).not.toHaveBeenCalled()
  })

  it('refuses a test-mode org agenda upload with 409 and starts no run', async () => {
    const orgSlug = `guard-upload-${Date.now()}`
    await testModeOrg(orgSlug)
    serveContext()
    mockS3()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'URL', sourceUrl: 'https://example.gov/packet.pdf' },
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(result.status).toBe(409)
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(0)
  })

  it('does not dispatch a manual schedule for a test-mode org', async () => {
    // `meeting_schedule` has its own dispatcher and its own copy of the guard,
    // so the briefing tests above say nothing about it. Same real switch, real
    // `AgentsService.run`, and the assertion is that no AgentRun is created.
    vi.stubEnv('AGENTS_ON_GP_API', SCHEDULE)
    const orgSlug = `guard-schedule-manual-${Date.now()}`
    const eo = await testModeOrg(orgSlug)
    serveContext()
    const agentsRun = vi.spyOn(service.app.get(AgentsService), 'run')

    await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'schedule')

    expect(agentsRun).not.toHaveBeenCalled()
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(0)
  })

  it('does not dispatch an automatic schedule for a test-mode org', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', SCHEDULE)
    // Without this the office-created hook returns before it reaches any
    // dispatcher, and the test would pass for the wrong reason.
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    const orgSlug = `guard-schedule-auto-${Date.now()}`
    const eo = await testModeOrg(orgSlug)
    await service.prisma.electedOffice.update({
      where: { id: eo.id },
      data: { onboardingCompletedAt: new Date() },
    })
    serveContext()
    const agentsRun = vi.spyOn(service.app.get(AgentsService), 'run')

    // The office-created hook is the path that fires the first schedule.
    await service.app.get(MeetingBriefingsService).onElectedOfficeCreated(
      await service.prisma.electedOffice.findUniqueOrThrow({
        where: { id: eo.id },
      }),
    )

    expect(agentsRun).not.toHaveBeenCalled()
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(0)
  })

  it('refuses a test-user owner the same way', async () => {
    // The other half of the guard: a real org whose owner is a test user.
    const orgSlug = `guard-testuser-${Date.now()}`
    await seedOrg(orgSlug)
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { email: `guard-${Date.now()}@test.goodparty.org` },
    })
    serveContext()
    await seedSchedule(orgSlug)
    const agentsRun = vi.spyOn(service.app.get(AgentsService), 'run')

    const eo = await service.prisma.electedOffice.findFirstOrThrow({
      where: { organizationSlug: orgSlug },
    })
    const result = await service.app
      .get(MeetingBriefingsService)
      .dispatchManual(eo.id, 'briefing')

    expect(result).toEqual({ dispatched: false })
    expect(agentsRun).not.toHaveBeenCalled()
  })
})

describe('the two-way reads a revert needs', () => {
  it('sees an in-flight briefing run on either engine', async () => {
    const orgSlug = `in-flight-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const meetingDate = '2026-07-15'
    // A briefing already dispatched, still running, on the PMF Engine's table.
    await seedExperimentRun(orgSlug, meetingDate, ExperimentRunStatus.RUNNING)
    const outcome = await service.app
      .get(MeetingBriefingsService)
      .dispatchBriefingIfDue(eo)
    expect(outcome).toEqual({
      dispatched: false,
      inFlight: true,
      meetingDate,
    })
  })

  it('sees an in-flight briefing run that gp-api started', async () => {
    const orgSlug = `in-flight-agent-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const meetingDate = '2026-07-15'
    await seedAgentRun(orgSlug, meetingDate, AgentRunStatus.running)
    const outcome = await service.app
      .get(MeetingBriefingsService)
      .dispatchBriefingIfDue(eo)
    expect(outcome).toEqual({
      dispatched: false,
      inFlight: true,
      meetingDate,
    })
  })

  it('refuses a briefing row for a run the org does not own', async () => {
    const orgSlug = `not-owner-${Date.now()}`
    await seedOrg(orgSlug)
    const run = await seedAgentRun(orgSlug, '2026-07-15')
    // A run id from another org is not this org's to complete.
    await seedOrg(`${orgSlug}-other`)
    const otherRun = await seedAgentRun(`${orgSlug}-other`, '2026-07-15')
    mockS3()
    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: otherRun.id, organizationSlug: orgSlug },
        READY_ARTIFACT('2026-07-15') as never,
      )
    const rows = await service.prisma.meetingBriefing.count({
      where: { agentRunId: otherRun.id },
    })
    expect(rows).toBe(0)
    expect(run.id).not.toBe(otherRun.id)
  })
})

describe('onBriefingArtifact', () => {
  it('writes the artifact on the row and no S3 object', async () => {
    const orgSlug = `artifact-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const meetingDate = '2026-07-15'
    const run = await seedAgentRun(orgSlug, meetingDate)
    const { upload } = mockS3()

    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        READY_ARTIFACT(meetingDate) as never,
      )

    const row = await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date(`${meetingDate}T00:00:00.000Z`),
        },
      },
    })
    expect(row.agentRunId).toBe(run.id)
    expect(row.experimentRunId).toBeNull()
    // The row is the artifact. A native run adds no second store, so there is
    // no object to drift from it and no orphan for a retry to leave behind.
    expect(row.artifact).toMatchObject({ briefing_status: 'briefing_ready' })
    expect(row.artifactBucket).toBeNull()
    expect(row.artifactKey).toBeNull()
    expect(upload).not.toHaveBeenCalled()
  })

  it('is idempotent: a redelivery leaves one row', async () => {
    const orgSlug = `artifact-twice-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const meetingDate = '2026-07-15'
    const run = await seedAgentRun(orgSlug, meetingDate)
    mockS3()
    const briefings = service.app.get(MeetingBriefingsService)

    await briefings.onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      READY_ARTIFACT(meetingDate) as never,
    )
    await briefings.onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      READY_ARTIFACT(meetingDate) as never,
    )

    const rows = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eo.id },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.agentRunId).toBe(run.id)
  })

  it('publishes nothing for a superseded run', async () => {
    // A run that lost its upload claim is marked superseded by the finalizer.
    // Its artifact was built from a document the official has replaced, so it
    // must not become the row — and its placeholder must not either, because
    // that would tell the next cron the agenda is unpublished.
    const orgSlug = `artifact-superseded-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedAgentRun(
      orgSlug,
      '2026-07-15',
      AgentRunStatus.superseded,
    )
    mockS3()

    const briefings = service.app.get(MeetingBriefingsService)
    await briefings.onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      READY_ARTIFACT('2026-07-15') as never,
    )
    await briefings.onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      PLACEHOLDER_ARTIFACT('2026-07-15') as never,
    )

    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
  })

  it('does not let an older run overwrite a newer briefing', async () => {
    // Two engines can finish one slot in either order. The row records when its
    // producing run started, so a late arrival from an older run loses.
    const orgSlug = `artifact-ordering-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    mockS3()
    const newer = await seedAgentRun(orgSlug, '2026-07-15')
    const older = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
        },
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      },
    })

    const briefings = service.app.get(MeetingBriefingsService)
    await briefings.onBriefingArtifact(
      { runId: newer.id, organizationSlug: orgSlug },
      READY_ARTIFACT('2026-07-15') as never,
    )
    const newerRow = await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        },
      },
    })

    const late = READY_ARTIFACT('2026-07-15')
    late.executive_summary.lead_in = 'Stale briefing from the older run.'
    await briefings.onBriefingArtifact(
      { runId: older.id, organizationSlug: orgSlug },
      late as never,
    )

    const after = await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: { id: newerRow.id },
    })
    expect(after.agentRunId).toBe(newer.id)
    expect(
      (after.artifact as { executive_summary?: { lead_in?: string } })
        .executive_summary?.lead_in,
    ).not.toBe('Stale briefing from the older run.')
  })

  it('a placeholder still records the location hint and skips the row', async () => {
    const orgSlug = `artifact-placeholder-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedAgentRun(orgSlug, '2026-07-15')
    mockS3()

    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        PLACEHOLDER_ARTIFACT('2026-07-15') as never,
      )

    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
    const hint = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: eo.id,
          type: MeetingResourceLocationType.AGENDA,
        },
      },
    })
    expect(hint?.agentRunId).toBe(run.id)
    expect(hint?.experimentRunId).toBeNull()
  })

  it('refuses a ready artifact whose agenda is another meeting"s, leaving the slot open', async () => {
    const orgSlug = `artifact-wrong-date-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedAgentRun(orgSlug, '2026-07-15')
    mockS3()
    const artifact = READY_ARTIFACT('2026-07-15')
    artifact.briefing_status = 'agenda_provided_by_user'
    artifact.run_metadata.packet_stated_meeting_date = '2026-06-01'
    artifact.run_metadata.packet_date_verification = 'mismatched'
    // The upload row this run dispatched, bound to the run on gp-api's column.
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: UserAgendaSource.UPLOAD,
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/upload.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
      },
    })

    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        artifact as never,
      )

    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
    const upload = await service.prisma.userAgendaUpload.findUniqueOrThrow({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        },
      },
    })
    expect(upload.refusalReason).toBe(
      'packet_date_mismatch:2026-06-01:2026-07-15',
    )
  })

  it('accepts a user packet for the same date', async () => {
    const orgSlug = `artifact-right-date-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedAgentRun(orgSlug, '2026-07-15')
    mockS3()
    const artifact = READY_ARTIFACT('2026-07-15')
    artifact.briefing_status = 'agenda_provided_by_user'
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: UserAgendaSource.UPLOAD,
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/upload.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
      },
    })

    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        artifact as never,
      )

    const row = await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        },
      },
    })
    expect(row.agentRunId).toBe(run.id)
    const upload = await service.prisma.userAgendaUpload.findUniqueOrThrow({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        },
      },
    })
    expect(upload.refusalReason).toBeNull()
  })

  it('does not accept a user packet when the upload row names a different run', async () => {
    const orgSlug = `artifact-other-upload-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedAgentRun(orgSlug, '2026-07-15')
    const staleRun = await seedAgentRun(orgSlug, '2026-07-15')
    mockS3()
    const artifact = READY_ARTIFACT('2026-07-15')
    artifact.briefing_status = 'agenda_provided_by_user'
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: UserAgendaSource.UPLOAD,
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/upload.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: staleRun.id,
      },
    })

    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        artifact as never,
      )

    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
    // The refusal belongs to the run that owns the upload row, so this run
    // cannot write its reason there. The row is left as the stale run's.
    const upload = await service.prisma.userAgendaUpload.findUniqueOrThrow({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        },
      },
    })
    expect(upload.agentRunId).toBe(staleRun.id)
    expect(upload.refusalReason).toBeNull()
  })
})

describe('a native upload run whose slot was replaced', () => {
  it('publishes nothing, because its input marks the submission it replaced', async () => {
    // The regression the delegate found: a gp-api UPLOAD run carried no marker,
    // so after a newer finalize rewrote the slot row it looked like the cron's
    // and published a briefing built from the document the official replaced.
    const orgSlug = `native-upload-replaced-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'hash',
        // What the finalize now writes: the submission, and no coordinates.
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-old',
        },
      },
    })
    // A newer submission owns the slot now.
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: 'UPLOAD',
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/newer.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: null,
        submissionId: 'submission-new',
      },
    })
    mockS3()

    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        READY_ARTIFACT('2026-07-15') as never,
      )

    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
    // And no location hint, which is the write only the binding gate protects.
    expect(
      await service.prisma.meetingResourceLocation.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
  })

  it('publishes when the marker still names the slot current submission', async () => {
    // The other half: the marker must not block the run that legitimately owns
    // the slot, or every native upload would stop publishing.
    const orgSlug = `native-upload-current-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-current',
        },
      },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: 'UPLOAD',
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/current.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
        submissionId: 'submission-current',
      },
    })
    mockS3()

    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        READY_ARTIFACT('2026-07-15') as never,
      )

    const row = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(run.id)
  })
})

describe('a shape change over a bound upload run', () => {
  it('moves the upload binding to the successor run in the same transaction', async () => {
    // A deploy that changes the manifest supersedes a queued upload run and
    // starts a successor from the same input. Without the transfer the
    // successor has no row naming it: it reads no packet, publishes nothing,
    // and leaves the official on "Finishing up" for a slot that never settles.
    const orgSlug = `supersede-binding-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const stale = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'an-old-shape',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-a',
        },
      },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: 'UPLOAD',
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/packet.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: stale.id,
        submissionId: 'submission-a',
      },
    })

    // Run the real worker path: a shape mismatch supersedes and starts fresh.
    await service.app.get(AgentsService).execute(
      {
        id: 'job-1',
        data: { runId: stale.id },
        signal: new AbortController().signal,
      } as never,
      { get: (token: never) => service.app.get(token) } as never,
    )

    const successor = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, id: { not: stale.id } },
    })
    const row = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(
      await service.prisma.agentRun.findUniqueOrThrow({
        where: { id: stale.id },
      }),
    ).toMatchObject({ status: AgentRunStatus.superseded })
    // The binding followed the successor, not the superseded run.
    expect(row.agentRunId).toBe(successor.id)
    expect(row.submissionId).toBe('submission-a')
  })

  it('does not take over a slot a concurrent finalize already moved', async () => {
    // The transfer is exact on purpose: only rows naming the superseded run
    // move. A finalize that has already rewritten the slot to its own
    // submission must keep it.
    const orgSlug = `supersede-no-takeover-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const stale = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'an-old-shape',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-a',
        },
      },
    })
    const otherRun = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'current',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-b',
        },
      },
    })
    // The later submission owns the slot.
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: 'UPLOAD',
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/newer.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: otherRun.id,
        submissionId: 'submission-b',
      },
    })

    await service.app.get(AgentsService).execute(
      {
        id: 'job-1',
        data: { runId: stale.id },
        signal: new AbortController().signal,
      } as never,
      { get: (token: never) => service.app.get(token) } as never,
    )

    const row = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(otherRun.id)
    expect(row.submissionId).toBe('submission-b')
  })
})

describe('an uploaded briefing whose artifact date differs from its dispatch date', () => {
  it('refuses it rather than publishing the wrong meeting under the right date', async () => {
    // The dispatcher chose the 15th; the model echoed the packet's own date
    // into `meeting_date`. Storing that under the 15th would serve the 16th's
    // content as the 15th's briefing, so it is refused and no row is written.
    const orgSlug = `upload-date-mismatch-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          // Dispatched for the 15th.
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-a',
        },
      },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: 'UPLOAD',
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/packet.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
        submissionId: 'submission-a',
      },
    })
    mockS3()

    // The packet header says the 16th; the slot is the 15th.
    const artifact = READY_ARTIFACT('2026-07-16')
    artifact.briefing_status = 'agenda_provided_by_user'
    await service.app
      .get(MeetingBriefingsService)
      .onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        artifact as never,
      )

    // Nothing published, and the upload row carries the machine-readable why.
    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
    const upload = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(upload.refusalReason).toBe(
      'artifact_date_mismatch:2026-07-16:2026-07-15',
    )
  })
})

describe('two runs finishing one slot together', () => {
  it('serializes publication so the older run cannot follow the newer one in', async () => {
    // Both runs pass the pre-flight check before either writes, then the newer
    // one commits and the older one would take the upsert's update branch. The
    // incumbent is re-read inside the slot lock, so the older run sees the row
    // the newer one just wrote and stands down.
    const orgSlug = `publish-race-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    mockS3()
    const now = Date.now()
    const newer = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
        },
        createdAt: new Date(now),
      },
    })
    const older = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
        },
        createdAt: new Date(now - 60 * 60 * 1000),
      },
    })

    // The newer run commits first, then the older one arrives — the forced
    // ordering the review asked for, which a plain Promise.all cannot guarantee.
    const briefings = service.app.get(MeetingBriefingsService)
    await briefings.onBriefingArtifact(
      { runId: newer.id, organizationSlug: orgSlug },
      READY_ARTIFACT('2026-07-15') as never,
    )
    const late = READY_ARTIFACT('2026-07-15')
    late.executive_summary.lead_in = 'Stale briefing from the older run.'
    await briefings.onBriefingArtifact(
      { runId: older.id, organizationSlug: orgSlug },
      late as never,
    )

    const rows = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eo.id },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.agentRunId).toBe(newer.id)
    // The artifact and its id are the newer run's, with no stale side effects.
    expect(
      (rows[0]?.artifact as { executive_summary?: { lead_in?: string } })
        .executive_summary?.lead_in,
    ).not.toBe('Stale briefing from the older run.')
  })
})

describe('a shape change after the slot moved on', () => {
  it('creates no successor when a finalize already replaced the binding', async () => {
    // The review's interleaving, forced without timing luck: the run is queued
    // for a retry when a finalize rewrites its slot to a newer submission. A
    // successor minted now would be live, pointed at by nothing, and free to
    // publish over the document that replaced it.
    const orgSlug = `supersede-replaced-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const stale = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'an-old-shape',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-a',
        },
      },
    })
    const winner = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'current',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-b',
        },
      },
    })
    // The later submission owns the slot.
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date('2026-07-15T00:00:00.000Z'),
        source: 'UPLOAD',
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/newer.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: winner.id,
        submissionId: 'submission-b',
      },
    })

    await service.app.get(AgentsService).execute(
      {
        id: 'job-1',
        data: { runId: stale.id },
        signal: new AbortController().signal,
      } as never,
      { get: (token: never) => service.app.get(token) } as never,
    )

    // No successor exists: the only runs are the two seeded ones.
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(2)
    const row = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(winner.id)
    expect(row.submissionId).toBe('submission-b')
  })

  it('creates no successor when another writer retires the run mid-flight', async () => {
    // The CAS, driven where it actually fires: `execute` reads the run as
    // running, and a finalize supersedes it between that read and `supersede`'s
    // write. The early terminal check cannot catch this — the status changed
    // after the read — so the conditional update is the only guard.
    const orgSlug = `supersede-midflight-${Date.now()}`
    await seedOrg(orgSlug)
    const stale = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'an-old-shape',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
          positionName: 'City Council',
          submissionId: 'submission-a',
        },
      },
    })

    // The barrier: the run is retired after `execute` has read it. The agent's
    // hook is the first thing supersede does, so retiring from inside it is
    // exactly the interleaving.
    const original = meetingBriefingAgent.onSupersedeStart
    if (!original)
      throw new Error('the briefing agent declares no pre-lock hook')
    const hook = vi
      .spyOn(meetingBriefingAgent, 'onSupersedeStart')
      .mockImplementation(async (args) => {
        await service.prisma.agentRun.update({
          where: { id: args.runId },
          data: { status: AgentRunStatus.superseded },
        })
        return true
      })

    try {
      await service.app.get(AgentsService).execute(
        {
          id: 'job-1',
          data: { runId: stale.id },
          signal: new AbortController().signal,
        } as never,
        { get: (token: never) => service.app.get(token) } as never,
      )
    } finally {
      hook.mockRestore()
    }

    // No successor was minted for a run another writer had already finished.
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(1)
  })
})

describe('the schedule chain reads both engines', () => {
  it('a gp-api schedule run chains a briefing and stamps its own hint', async () => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    const orgSlug = `schedule-chain-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    await service.prisma.electedOffice.update({
      where: { id: eo.id },
      data: { onboardingCompletedAt: new Date() },
    })
    serveContext()
    const agentsRun = vi
      .spyOn(service.app.get(AgentsService), 'run')
      .mockResolvedValue({ runId: 'chained-briefing' })

    const scheduleRun = await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_schedule',
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'hash',
        input: { organizationSlug: orgSlug },
      },
    })

    await service.app.get(MeetingBriefingsService).onScheduleArtifact(
      { runId: scheduleRun.id, organizationSlug: orgSlug },
      {
        generated_at: '2026-07-01T00:00:00.000Z',
        status: 'found',
        meeting_name: 'City Council',
        location: 'City Hall',
        rrule: 'FREQ=DAILY',
        human: 'Daily',
        time: '23:59',
        timezone: 'America/Chicago',
        duration_minutes: 120,
        sources: [{ url: 'https://city.gov', note: 'city site' }],
        discovered_schedule_location: 'https://city.gov/agendas',
      },
    )

    expect(agentsRun).toHaveBeenCalledWith(
      BRIEFING,
      expect.objectContaining({ organizationSlug: orgSlug }),
    )
    const hint = await service.prisma.meetingResourceLocation.findUniqueOrThrow(
      {
        where: {
          electedOfficeId_type: {
            electedOfficeId: eo.id,
            type: MeetingResourceLocationType.SCHEDULE,
          },
        },
      },
    )
    expect(hint.agentRunId).toBe(scheduleRun.id)
    expect(hint.experimentRunId).toBeNull()
  })
})
