import { AgentsService } from '@/agents/agents.service'
import type {
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
} from '@ai-sdk/provider'
import { HttpStatus } from '@nestjs/common'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { v7 as uuidv7 } from 'uuid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as agentModels from '@/agents/agentModels'
import { AGENTS } from '@/agents/agents.registry'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import {
  AgentRunStatus,
  type ElectedOffice,
  MeetingResourceLocationType,
} from '@/generated/prisma'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { useTestService } from '@/test-service'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'
import {
  isUsableFoundSchedule,
  jurisdictionMatchesDistrict,
  MeetingScheduleInputSchema,
  MeetingScheduleOutputSchema,
  StoredMeetingScheduleSchema,
} from './meetingSchedule.schema'

const service = useTestService({ jobs: true })

const BASE = '/v1/meetings/briefings/dispatch'

let orgSlug: string
let electedOffice: ElectedOffice
// Restored one by one: restoreAllMocks would also undo the test service's own
// session-token mock.
const spies: { mockRestore: () => void }[] = []

const AGENDAS_URL = 'https://www.burnsvillemn.gov/agendas'

const FOUND = {
  generated_at: '2026-11-23T00:00:00Z',
  status: 'found',
  jurisdiction: 'Burnsville',
  meeting_name: 'City Council',
  location: 'City Hall Council Chambers, 200 Main St',
  rrule: 'FREQ=MONTHLY;BYDAY=2MO,4MO',
  exdates: [],
  rdates: [],
  human: 'Second and fourth Monday of every month',
  time: '23:59',
  timezone: 'America/Chicago',
  duration_minutes: 120,
  sources: [
    {
      url: AGENDAS_URL,
      note: 'The agendas page states the 2nd and 4th Monday at 7 PM.',
    },
  ],
  discovered_schedule_location: AGENDAS_URL,
}

const toolCall = (toolName: string, input: unknown) => ({
  type: 'tool-call' as const,
  toolCallId: `call-${uuidv7()}`,
  toolName,
  input: JSON.stringify(input),
})

// The run's steps, picked by how many assistant turns are already in the
// prompt: fetch the official agendas page, then submit what it said.
const scriptedModel = (output: unknown = FOUND) => {
  const prompts: string[] = []
  const reply = (options: LanguageModelV3CallOptions) => {
    prompts.push(JSON.stringify(options.prompt))
    const step = options.prompt.filter((m) => m.role === 'assistant').length
    if (step === 0) return toolCall('fetchPage', { url: AGENDAS_URL })
    return toolCall('submitOutput', { output })
  }
  const model = new MockLanguageModelV3({
    doStream: async (options) => ({
      stream: simulateReadableStream<LanguageModelV3StreamPart>({
        chunks: [
          { type: 'stream-start', warnings: [] },
          reply(options),
          {
            type: 'finish',
            finishReason: { unified: 'tool-calls', raw: 'tool_use' },
            usage: {
              inputTokens: {
                total: 2000,
                noCache: 2000,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 200, text: 200, reasoning: undefined },
            },
          },
        ],
      }),
    }),
  })
  spies.push(
    vi.spyOn(agentModels, 'resolveAgentModel').mockReturnValue({
      model,
      modelId: 'bedrock.anthropic.claude-sonnet-4-6',
      provider: 'anthropic',
    }),
  )
  return prompts
}

const dispatchSchedule = () =>
  service.client.post<{ dispatched: boolean }>(BASE, {
    electedOfficeId: electedOffice.id,
    kind: 'schedule',
  })

beforeEach(async () => {
  orgSlug = `eo-meeting-schedule-${uuidv7()}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  electedOffice = await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: orgSlug },
  })
  spies.push(
    vi
      .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
      .mockResolvedValue({
        state: 'MN',
        positionName: 'Burnsville City Council Member',
      }),
    // fetchPage reads through the guard on every call; a stand-in page keeps
    // the test off the network.
    vi.spyOn(service.app.get(AgentWebService), 'request').mockResolvedValue({
      status: 200,
      contentType: 'text/html',
      body: Buffer.from('<html><body>2nd and 4th Monday</body></html>'),
    }),
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  spies.splice(0).forEach((spy) => spy.mockRestore())
})

// The schedule run has to be real for a chain test (its artifact is what the
// chain reads); only the briefing it fires is stubbed.
const stubBriefingDispatch = () => {
  const agents = service.app.get(AgentsService)
  const real = agents.run.bind(agents)
  const spy = vi
    .spyOn(agents, 'run')
    .mockImplementation(async (name, input, options) =>
      name === 'meeting_briefing'
        ? { runId: 'agent-run-1' }
        : real(name, input, options),
    )
  spies.push(spy)
  return spy
}

describe('meeting_schedule on gp-api agents', () => {
  it('runs on gp-api agents and persists the hint it found', async () => {
    scriptedModel()

    const res = await dispatchSchedule()
    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ dispatched: true, kind: 'schedule' })
    await service.jobs.settle()

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: 'meeting_schedule' },
    })
    expect(run.status).toBe(AgentRunStatus.completed)
    expect(run.input).toMatchObject({
      organizationSlug: orgSlug,
      state: 'MN',
      office: 'Burnsville City Council Member',
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    })

    const hint = await service.prisma.meetingResourceLocation.findUnique({
      where: {
        electedOfficeId_type: {
          electedOfficeId: electedOffice.id,
          type: MeetingResourceLocationType.SCHEDULE,
        },
      },
    })
    expect(hint?.description).toBe(FOUND.discovered_schedule_location)
  })

  it('refuses a wrong-jurisdiction submit in the loop, then accepts the corrected one', async () => {
    vi.mocked(
      service.app.get(OrganizationsService).resolveServeContext,
    ).mockResolvedValue({
      state: 'MN',
      positionName: 'Mayor',
      l2DistrictType: 'City',
      l2DistrictName: 'WAYZATA CITY',
    })
    const prompts: string[] = []
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        prompts.push(JSON.stringify(options.prompt))
        const step = options.prompt.filter(
          (message) => message.role === 'assistant',
        ).length
        const reply =
          step === 0
            ? toolCall('fetchPage', { url: AGENDAS_URL })
            : toolCall('submitOutput', {
                output:
                  step === 1
                    ? { ...FOUND, jurisdiction: 'Minneapolis' }
                    : { ...FOUND, jurisdiction: 'Wayzata' },
              })
        return {
          stream: simulateReadableStream<LanguageModelV3StreamPart>({
            chunks: [
              { type: 'stream-start', warnings: [] },
              reply,
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                usage: {
                  inputTokens: {
                    total: 2000,
                    noCache: 2000,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  outputTokens: {
                    total: 200,
                    text: 200,
                    reasoning: undefined,
                  },
                },
              },
            ],
          }),
        }
      },
    })
    spies.push(
      vi.spyOn(agentModels, 'resolveAgentModel').mockReturnValue({
        model,
        modelId: 'bedrock.anthropic.claude-sonnet-4-6',
        provider: 'anthropic',
      }),
    )

    await dispatchSchedule()
    await service.jobs.settle()

    expect(
      prompts.some((prompt) =>
        prompt.includes("does not match the office's known district"),
      ),
    ).toBe(true)
    expect(
      prompts.some((prompt) =>
        prompt.includes('The schedule jurisdiction \\"Minneapolis\\"'),
      ),
    ).toBe(true)
    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: 'meeting_schedule' },
    })
    expect(run.status).toBe(AgentRunStatus.completed)
    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: electedOffice.id },
    })
    expect(row.artifact).toMatchObject({ jurisdiction: 'Wayzata' })
  })

  // A hint can already point at a PMF Engine run, written before the switch
  // flipped. The gp-api run rewrites the description, and the stale pointer
  // would credit the schedule it replaced.
  it('clears the retired run pointer when an AgentRun writes over its hint', async () => {
    await service.prisma.meetingResourceLocation.create({
      data: {
        electedOfficeId: electedOffice.id,
        type: MeetingResourceLocationType.SCHEDULE,
        description: 'https://www.burnsvillemn.gov/old-schedule',
        experimentRunId: 'historical-schedule',
      },
    })
    scriptedModel()

    await dispatchSchedule()
    await service.jobs.settle()

    const hint = await service.prisma.meetingResourceLocation.findUniqueOrThrow(
      {
        where: {
          electedOfficeId_type: {
            electedOfficeId: electedOffice.id,
            type: MeetingResourceLocationType.SCHEDULE,
          },
        },
      },
    )
    expect(hint.description).toBe(FOUND.discovered_schedule_location)
    // The native schedule write passes no run id, so the retired pointer is
    // cleared rather than carried onto a row the gp-api run now owns.
    expect(hint.experimentRunId).toBeNull()
    expect(hint.agentRunId).toBeNull()
  })

  it('reads the schedule back from the AgentRun when that engine holds it', async () => {
    scriptedModel()
    await dispatchSchedule()
    await service.jobs.settle()

    const schedule = await service.app
      .get(MeetingBriefingsService)
      .loadLatestScheduleForOrg(orgSlug)

    expect(schedule).toEqual(FOUND)
  })

  it('feeds a hint the previous run left into the next run, in gp-api names', async () => {
    await service.prisma.meetingResourceLocation.create({
      data: {
        electedOfficeId: electedOffice.id,
        type: MeetingResourceLocationType.SCHEDULE,
        description: 'https://www.burnsvillemn.gov/2041/Government-Operations',
      },
    })
    const prompts = scriptedModel()

    await dispatchSchedule()
    await service.jobs.settle()

    expect(prompts[0]).toContain(
      'https://www.burnsvillemn.gov/2041/Government-Operations',
    )
  })

  // onArtifact can run twice for one run (a crash before the run is marked
  // complete). Writing the hint twice is an upsert, and the second write is a
  // no-op with the same description.
  it('writes the same hint again when onArtifact runs twice', async () => {
    scriptedModel()
    await dispatchSchedule()
    await service.jobs.settle()
    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: 'meeting_schedule' },
    })

    await AGENTS.meeting_schedule?.onArtifact(
      FOUND,
      { runId: run.id, input: MeetingScheduleInputSchema.parse(run.input) },
      { get: (type) => service.app.get(type, { strict: false }) },
    )

    expect(
      await service.prisma.meetingResourceLocation.count({
        where: { electedOfficeId: electedOffice.id },
      }),
    ).toBe(1)
  })

  it('chains a briefing after a schedule lands for an onboarded office', async () => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    await service.prisma.electedOffice.update({
      where: { id: electedOffice.id },
      data: { onboardingCompletedAt: new Date() },
    })
    const briefingDispatch = stubBriefingDispatch()
    // Daily, so a meeting always falls inside the 3-day imminence window
    // whatever day the suite runs.
    scriptedModel({ ...FOUND, rrule: 'FREQ=DAILY', human: 'Every day' })

    await dispatchSchedule()
    await service.jobs.settle()

    expect(
      briefingDispatch.mock.calls
        .map((call) => call[0])
        .filter((name) => name === 'meeting_briefing'),
    ).toEqual(['meeting_briefing'])
  })

  it('chains no briefing for an office still in onboarding', async () => {
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    const briefingDispatch = stubBriefingDispatch()
    // Daily too, so the gate this case exercises is the onboarding one and not
    // an empty imminence window that would pass on most days for the wrong
    // reason.
    scriptedModel({ ...FOUND, rrule: 'FREQ=DAILY', human: 'Every day' })

    await dispatchSchedule()
    await service.jobs.settle()

    expect(
      briefingDispatch.mock.calls.filter(
        ([name]) => name === 'meeting_briefing',
      ),
    ).toHaveLength(0)
  })

  it('starts no run the second time a schedule already exists for the org', async () => {
    // Automation on, so the duplicate-run guard is the only thing between this
    // hook and a second run.
    vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
    scriptedModel()
    await dispatchSchedule()
    await service.jobs.settle()

    await service.app
      .get(MeetingBriefingsService)
      .onElectedOfficeCreated(electedOffice)

    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(1)
  })

  it('starts no run for an organization in test mode', async () => {
    await service.prisma.organization.update({
      where: { slug: orgSlug },
      data: { testModeCreatedAt: new Date() },
    })

    await dispatchSchedule()

    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(0)
  })

  it('takes a not_found run as an answer, with no hint to persist', async () => {
    scriptedModel({
      generated_at: '2026-11-23T00:00:00Z',
      status: 'not_found',
      jurisdiction: '',
      meeting_name: '',
      location: '',
      rrule: '',
      exdates: [],
      rdates: [],
      human: '',
      time: '',
      timezone: '',
      duration_minutes: 0,
      sources: [
        {
          url: 'https://www.burnsvillemn.gov/agendas',
          note: 'The page lists dates but states no recurrence.',
        },
      ],
      discovered_schedule_location: null,
    })

    await dispatchSchedule()
    await service.jobs.settle()

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: 'meeting_schedule' },
    })
    expect(run.status).toBe(AgentRunStatus.completed)
    expect(
      await service.prisma.meetingResourceLocation.count({
        where: { electedOfficeId: electedOffice.id },
      }),
    ).toBe(0)
  })
})

describe('the stored schedule shape', () => {
  it('marks a found schedule with no usable rule as unusable without hiding it', () => {
    for (const broken of [
      { ...FOUND, rrule: '' },
      { ...FOUND, rrule: 'FREQ=BOGUS' },
      { ...FOUND, rrule: 'FREQ=WEEKLY;BYDAY=INVALID' },
      { ...FOUND, rrule: 'FREQ=WEEKLY;INTERVAL=0' },
      { ...FOUND, rrule: 'FREQ=WEEKLY;INTERVAL=-1' },
      { ...FOUND, rrule: 'FREQ=WEEKLY;COUNT=0' },
      { ...FOUND, rrule: 'FREQ=WEEKLY;COUNT=-1' },
      { ...FOUND, rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30' },
      { ...FOUND, rrule: 'FREQ=DAILY;COUNT=0\nRDATE:20000102T235900' },
      { ...FOUND, time: '' },
      { ...FOUND, timezone: '' },
      { ...FOUND, timezone: 'Mars/Olympus_Mons' },
    ]) {
      expect(isUsableFoundSchedule(broken)).toBe(false)
      expect(StoredMeetingScheduleSchema.parse(broken).status).toBe('found')
    }
  })

  it.each([FOUND.rrule, 'FREQ=WEEKLY;INTERVAL=2;COUNT=1'])(
    'keeps a usable stored schedule found with %s',
    (rrule) => {
      const schedule = { ...FOUND, rrule }
      expect(isUsableFoundSchedule(schedule)).toBe(true)
      expect(StoredMeetingScheduleSchema.parse(schedule).status).toBe('found')
    },
  )
})

describe('the schedule the product serves', () => {
  const load = () =>
    service.app.get(MeetingBriefingsService).loadLatestScheduleForOrg(orgSlug)

  const seedScheduleRow = async (artifact = FOUND) => {
    await service.prisma.meetingSchedule.create({
      data: {
        electedOfficeId: electedOffice.id,
        artifact,
        sourceRunId: 'a-run-that-no-longer-exists',
        sourceRunCreatedAt: new Date(),
      },
    })
  }

  it('serves the product row, reading no run table', async () => {
    await seedScheduleRow()
    const agentRunRead = vi.spyOn(service.prisma.agentRun, 'findFirst')
    const getFile = vi.spyOn(service.app.get(S3Service), 'getFile')
    spies.push(agentRunRead, getFile)

    const schedule = await load()

    expect(schedule).toEqual(FOUND)
    expect(agentRunRead).not.toHaveBeenCalled()
    expect(getFile).not.toHaveBeenCalled()
  })

  it('keeps a stored recurrence that cannot be parsed out of the usable set', async () => {
    await seedScheduleRow({ ...FOUND, rrule: 'FREQ=WEEKLY;BYDAY=INVALID' })

    const schedule = await load()
    expect(schedule).toMatchObject({ rrule: 'FREQ=WEEKLY;BYDAY=INVALID' })
    expect(isUsableFoundSchedule(schedule!)).toBe(false)
  })

  it('serves a stored not_found result as terminal', async () => {
    await seedScheduleRow({ ...FOUND, status: 'not_found', rrule: '' })

    expect(await load()).toMatchObject({ status: 'not_found' })
  })

  // The row names the run that wrote it, and the run goes away with the engine
  // that owned it: the artifact is the row's, so the row alone is enough.
  it('serves a schedule whose run no longer exists', async () => {
    await seedScheduleRow()

    expect(await load()).toEqual(FOUND)
  })
})

describe('schedule jurisdiction matching', () => {
  it('rejects Minneapolis for Mayor in Wayzata', () => {
    expect(
      jurisdictionMatchesDistrict('Minneapolis', 'WAYZATA CITY', 'MN', 'City'),
    ).toBe(false)
  })

  it.each([
    ['Wayzata', 'WAYZATA CITY', 'City'],
    ['City of Wayzata', 'WAYZATA CITY', 'City'],
    ['Wayzata, MN', 'WAYZATA CITY', 'City'],
    ['Hennepin County', 'HENNEPIN COUNTY', 'County'],
    ['Hennepin', 'HENNEPIN COUNTY', 'County'],
    ['Springfield', 'SPRINGFIELD CITY WARD 4', 'City_Ward'],
    ['Flint', 'FLINT CITY WARD 3 (EST.)', 'City_Ward'],
    ['Alvin', 'ALVIN CITY CNCL D', 'City_Council_Commissioner_District'],
    ['Phoenix', 'PHOENIX CITY CNCL 8', 'City_Council_Commissioner_District'],
    [
      'New York',
      'NEW YORK CITY CNCL DIST 25 (EST.)',
      'City_Council_Commissioner_District',
    ],
    [
      'New York City',
      'NEW YORK CITY CNCL DIST 25 (EST.)',
      'City_Council_Commissioner_District',
    ],
    ['Saint Paul', 'ST PAUL CITY', 'City'],
  ])(
    'matches %s with %s district %s',
    (jurisdiction, districtName, districtType) => {
      expect(
        jurisdictionMatchesDistrict(
          jurisdiction,
          districtName,
          'MN',
          districtType,
        ),
      ).toBe(true)
    },
  )

  it.each([
    ['Baltimore County', 'BALTIMORE CITY', 'City'],
    ['Baltimore City', 'BALTIMORE COUNTY', 'County'],
    ['Minneapolis', 'WAYZATA CITY', 'City'],
  ])(
    'rejects %s for district %s (%s)',
    (jurisdiction, districtName, districtType) => {
      expect(
        jurisdictionMatchesDistrict(
          jurisdiction,
          districtName,
          'MN',
          districtType,
        ),
      ).toBe(false)
    },
  )

  it.each([
    ['Los Angeles Unified School District', 'LAUSD', 'SchoolDistrict'],
    ['Los Angeles', 'LAUSD', 'SchoolDistrict'],
    ['Atlanta', 'ATLANTA CITY SCHOOL DISTRICT', 'City_School_District'],
    ['Michigan', 'MI STATE HOUSE DISTRICT 5', 'State_House_District'],
    ['Something Else', 'District 5', 'City Council'],
  ])(
    'lets a non-place district %s / %s (%s) through',
    (jurisdiction, districtName, districtType) => {
      expect(
        jurisdictionMatchesDistrict(
          jurisdiction,
          districtName,
          'MN',
          districtType,
        ),
      ).toBe(true)
    },
  )

  it('refuses a Minneapolis schedule for Wayzata at submit time', () => {
    const input = MeetingScheduleInputSchema.parse({
      organizationSlug: 'eo-wayzata',
      state: 'MN',
      office: 'Mayor',
      l2DistrictType: 'City',
      l2DistrictName: 'WAYZATA CITY',
      today: '2026-12-28',
    })
    const validate = AGENTS.meeting_schedule?.validateOutput
    expect(validate).toBeDefined()
    expect(
      validate?.({ ...FOUND, jurisdiction: 'Minneapolis' }, input),
    ).toContain('WAYZATA CITY')
    expect(
      validate?.({ ...FOUND, jurisdiction: 'Wayzata' }, input),
    ).toBeUndefined()
  })

  it('accepts a schedule for a district L2 name with a qualifier and council suffix', () => {
    const input = MeetingScheduleInputSchema.parse({
      organizationSlug: 'eo-flint',
      state: 'MI',
      office: 'Mayor',
      l2DistrictType: 'City_Ward',
      l2DistrictName: 'FLINT CITY WARD 3 (EST.)',
      today: '2026-12-28',
    })
    const validate = AGENTS.meeting_schedule?.validateOutput
    expect(validate).toBeDefined()
    expect(
      validate?.({ ...FOUND, jurisdiction: 'Flint' }, input),
    ).toBeUndefined()
  })

  it('accepts exception dates in a found artifact and requires them on not_found', () => {
    const wayzata = {
      ...FOUND,
      jurisdiction: 'Wayzata',
      rrule: 'FREQ=MONTHLY;BYDAY=1TU,3TU',
      exdates: ['2027-07-06', '2027-08-03'],
      rdates: ['2027-08-04'],
    }
    expect(MeetingScheduleOutputSchema.parse(wayzata)).toMatchObject(wayzata)
    expect(() =>
      MeetingScheduleOutputSchema.parse({
        ...wayzata,
        status: 'not_found',
        jurisdiction: '',
        rrule: '',
        exdates: [],
        rdates: [],
        meeting_name: '',
        location: '',
        human: '',
        time: '',
        timezone: '',
        duration_minutes: 0,
        sources: [],
        discovered_schedule_location: null,
      }),
    ).not.toThrow()
  })
})
