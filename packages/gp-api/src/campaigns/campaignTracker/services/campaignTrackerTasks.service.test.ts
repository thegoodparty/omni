import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { useTestService } from '@/test-service'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import { parseIsoDateAsUTC } from 'src/shared/util/date.util'
import {
  CampaignTaskType,
  CampaignTrackerTask,
  ExperimentRunStatus,
} from '../../../generated/prisma'
import {
  CampaignTrackerTasksService,
  trackerArtifactSchema,
} from './campaignTrackerTasks.service'
import {
  BALLOT_ACCESS_TASK_TITLES,
  CAMPAIGN_STORY_TASK_TITLES,
} from './staticTrackerTasks.util'
import { CAMPAIGN_TRACKER_EXPERIMENT_TYPE } from '../campaignTracker.consts'
import { SlackChannel } from 'src/vendors/slack/slackService.types'
import { S3Service } from 'src/vendors/aws/services/s3.service'

// Direct-instantiation unit test (mirrors campaignStrategy.cap.test.ts): the
// service reads through this.model / this.client (both resolved from _prisma),
// so we override _prisma + logger after construction.

const makeService = () => {
  const prisma = {
    campaignTrackerTask: {
      count: vi.fn().mockResolvedValue(0),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn().mockResolvedValue({ id: 't1' }),
    },
    agentRun: { findFirst: vi.fn().mockResolvedValue(null) },
    experimentRun: { findFirst: vi.fn().mockResolvedValue(null) },
    campaign: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirst: vi.fn().mockResolvedValue({ id: 42 }),
      findUnique: vi
        .fn()
        .mockResolvedValue({ id: 42, isPro: false, data: {}, user: null }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 42, data: {} }),
      update: vi.fn().mockResolvedValue({}),
    },
    campaignUpdateHistory: {
      create: vi.fn().mockResolvedValue({ id: 99 }),
      delete: vi.fn().mockResolvedValue({}),
      findUniqueOrThrow: vi
        .fn()
        .mockResolvedValue({ id: 99, type: 'text', quantity: 5 }),
    },
    campaignStory: { findUnique: vi.fn().mockResolvedValue(null) },
    tcrCompliance: { findUnique: vi.fn().mockResolvedValue(null) },
    website: { findUnique: vi.fn().mockResolvedValue(null) },
    campaignStrategy: {
      findUnique: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  }
  const experimentRuns = {
    dispatchRun: vi.fn().mockResolvedValue({ runId: 'r1' }),
    findFirst: vi.fn().mockResolvedValue(null),
    markFailed: vi.fn().mockResolvedValue(undefined),
  }
  const s3 = { getFile: vi.fn() }
  const slack = { message: vi.fn().mockResolvedValue('ok') }
  // Default: story unfinished, which is the state that produces the row.
  const storyState = { read: vi.fn().mockResolvedValue({ complete: false }) }
  const moduleRef = { get: vi.fn() }
  const service = new CampaignTrackerTasksService(
    experimentRuns as never,
    moduleRef as never,
    s3 as never,
    slack as never,
    storyState as never,
  )
  Object.defineProperty(service, '_prisma', { value: prisma })
  Object.assign(service, {
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  })
  return { service, prisma, experimentRuns, s3, slack, storyState, moduleRef }
}

const campaign = (over: Record<string, unknown> = {}) =>
  ({
    id: 42,
    organizationSlug: 'org-1',
    createdAt: new Date('2026-06-01'),
    details: {
      raceId: 'race-abc',
      electionDate: '2026-11-03',
      state: 'NC',
      city: 'Asheville',
    },
    user: { clerkId: 'clk_1', firstName: 'Jordan', lastName: 'Nguyen' },
    ...over,
  }) as never

// A Pro campaign as returned by findUnique({ include: { user } }): the shape
// the Slack notifications read (isPro gate, name, hubspotId).
const proCampaign = (over: Record<string, unknown> = {}) =>
  ({
    id: 42,
    isPro: true,
    data: { name: 'Jordan Nguyen', hubspotId: 'hs-9' },
    user: { firstName: 'Jordan', lastName: 'Nguyen' },
    ...over,
  }) as never

describe('CampaignTrackerTasksService.dispatchGeneration', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })

  it('skips dispatch when raceId / clerkId / name is missing', async () => {
    await h.service.dispatchGeneration(
      campaign({ details: {}, user: null }),
      'initial',
    )
    expect(h.experimentRuns.dispatchRun).not.toHaveBeenCalled()
  })

  it('dispatches initial with the personalization params (no catalog/prior tasks in params)', async () => {
    await h.service.dispatchGeneration(campaign(), 'initial')

    expect(h.experimentRuns.dispatchRun).toHaveBeenCalledTimes(1)
    const arg = firstOrThrow(h.experimentRuns.dispatchRun.mock.calls)[0]
    expect(arg.type).toBe(CAMPAIGN_TRACKER_EXPERIMENT_TYPE)
    expect(arg.organizationSlug).toBe('org-1')
    expect(arg.clerkUserId).toBe('clk_1')

    const p = arg.params
    expect(p.mode).toBe('initial')
    expect(p.user_full_name).toBe('Jordan Nguyen')
    expect(p.race_id).toBe('race-abc')
    // The catalog ships as an experiment attachment and prior tasks come via
    // MCP — neither is sent in params (that's how we stay under the 6 KB cap).
    expect(p).not.toHaveProperty('task_catalog')
    expect(p).not.toHaveProperty('prior_tasks')
  })

  it('does not query the DB for prior tasks (weekly fetches them via MCP)', async () => {
    await h.service.dispatchGeneration(campaign(), 'weekly')
    const p = firstOrThrow(h.experimentRuns.dispatchRun.mock.calls)[0].params
    expect(p.mode).toBe('weekly')
    expect(p).not.toHaveProperty('prior_tasks')
    // no prior-tasks read against the tracker model
    expect(h.prisma.campaignTrackerTask.findMany).not.toHaveBeenCalled()
  })

  it('assembles campaign_plan + campaign_story from the DB', async () => {
    h.prisma.campaignStory.findUnique.mockResolvedValueOnce({
      background: 'Local business owner',
    })
    // The "why" (bio) and issues live on the website now (shared with
    // Pro-upgrade).
    h.prisma.website.findUnique.mockResolvedValueOnce({
      content: {
        about: { bio: 'I care', issues: [{ description: 'Housing' }] },
      },
    })
    h.prisma.campaignStrategy.findUnique.mockResolvedValueOnce({
      opportunities: [{ content: 'Engaged renters' }],
      challenges: [{ content: 'Low turnout' }],
      opponents: [{ fullName: 'Jane Doe', partyAffiliation: 'Independent' }],
    })
    await h.service.dispatchGeneration(campaign(), 'initial')

    const p = firstOrThrow(h.experimentRuns.dispatchRun.mock.calls)[0].params
    expect(p.campaign_story).toContain('I care')
    expect(p.campaign_story).toContain('Housing')
    expect(p.campaign_plan).toContain('Engaged renters')
    expect(p.campaign_plan).toContain('Jane Doe (Independent)')
  })

  it('sends null plan/story when neither exists', async () => {
    await h.service.dispatchGeneration(campaign(), 'initial')
    const p = firstOrThrow(h.experimentRuns.dispatchRun.mock.calls)[0].params
    expect(p.campaign_plan).toBeNull()
    expect(p.campaign_story).toBeNull()
  })
})

describe('CampaignTrackerTasksService.materializeStaticTasks', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })

  const titlesFromFirstCreateMany = () =>
    firstOrThrow(
      h.prisma.campaignTrackerTask.createMany.mock.calls,
    )[0].data.map((row: { title: string }) => row.title)

  it('omits the ballot-access rows for a candidate already on the ballot', async () => {
    await h.service.materializeStaticTasks(
      campaign({ ballotStatus: 'on-ballot' }),
    )
    const titles = titlesFromFirstCreateMany()
    for (const title of BALLOT_ACCESS_TASK_TITLES) {
      expect(titles).not.toContain(title)
    }
  })

  it('includes the ballot-access rows when no answer was ever given', async () => {
    await h.service.materializeStaticTasks(campaign({ ballotStatus: null }))
    const titles = titlesFromFirstCreateMany()
    for (const title of BALLOT_ACCESS_TASK_TITLES) {
      expect(titles).toContain(title)
    }
  })

  it('includes the story row while the story is unfinished', async () => {
    await h.service.materializeStaticTasks(campaign())
    const titles = titlesFromFirstCreateMany()
    for (const title of CAMPAIGN_STORY_TASK_TITLES) {
      expect(titles).toContain(title)
    }
  })

  // The row is the record of the work either way; only its completion
  // mirrors the story.
  it('still materializes the story row when the story is complete, ticked', async () => {
    h.storyState.read.mockResolvedValue({ complete: true })
    await h.service.materializeStaticTasks(campaign())
    const rows = firstOrThrow(
      h.prisma.campaignTrackerTask.createMany.mock.calls,
    )[0].data as { title: string; completed?: boolean }[]
    const story = rows.find((row) =>
      CAMPAIGN_STORY_TASK_TITLES.includes(row.title),
    )
    expect(story).toBeDefined()
    expect(story?.completed).toBe(true)
  })

  it('leaves the story row open while the story is unfinished', async () => {
    await h.service.materializeStaticTasks(campaign())
    const rows = firstOrThrow(
      h.prisma.campaignTrackerTask.createMany.mock.calls,
    )[0].data as { title: string; completed?: boolean; link?: string }[]
    const story = rows.find((row) =>
      CAMPAIGN_STORY_TASK_TITLES.includes(row.title),
    )
    expect(story?.completed).toBe(false)
    expect(story?.link).toBe('/dashboard?personalize=1')
  })
})

describe('CampaignTrackerTasksService.reconcileCampaignStoryTask', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
    // Static rows already exist, so the reconcile is past its pre-bootstrap
    // guard.
    h.prisma.campaignTrackerTask.count.mockResolvedValue(1)
  })

  it('does nothing before the static rows exist', async () => {
    h.prisma.campaignTrackerTask.count.mockResolvedValue(0)

    await h.service.reconcileCampaignStoryTask(campaign())

    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.deleteMany).not.toHaveBeenCalled()
  })

  // Never deleted: the task is the record of the work, so finishing the story
  // ticks it rather than making it vanish.
  it('ticks the story row once the story is complete', async () => {
    h.storyState.read.mockResolvedValue({ complete: true })
    h.prisma.campaignTrackerTask.findMany.mockResolvedValue([
      { id: 't1', completed: false },
    ])

    await h.service.reconcileCampaignStoryTask(campaign())

    expect(h.prisma.campaignTrackerTask.deleteMany).not.toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['t1'] } },
      data: { completed: true },
    })
  })

  it('leaves an already-ticked row alone when the story is still complete', async () => {
    h.storyState.read.mockResolvedValue({ complete: true })
    h.prisma.campaignTrackerTask.findMany.mockResolvedValue([
      { id: 't1', completed: true },
    ])

    await h.service.reconcileCampaignStoryTask(campaign())

    expect(h.prisma.campaignTrackerTask.updateMany).not.toHaveBeenCalled()
  })

  it('adds the story row when it is missing and the story is unfinished', async () => {
    h.prisma.campaignTrackerTask.findMany.mockResolvedValue([])

    await h.service.reconcileCampaignStoryTask(campaign())

    const rows = firstOrThrow(
      h.prisma.campaignTrackerTask.createMany.mock.calls,
    )[0].data as { title: string }[]
    expect(rows.map((row) => row.title)).toEqual(CAMPAIGN_STORY_TASK_TITLES)
  })

  it('leaves an open story row alone', async () => {
    h.prisma.campaignTrackerTask.findMany.mockResolvedValue([
      { id: 't1', completed: false },
    ])

    await h.service.reconcileCampaignStoryTask(campaign())

    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.updateMany).not.toHaveBeenCalled()
  })

  // The row mirrors story data, not intent: checking it off without filling
  // anything in would otherwise disagree with the card pinned above the rail.
  it('reopens a story row that was checked off with the story still unfinished', async () => {
    h.prisma.campaignTrackerTask.findMany.mockResolvedValue([
      { id: 't1', completed: true },
    ])

    await h.service.reconcileCampaignStoryTask(campaign())

    expect(h.prisma.campaignTrackerTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['t1'] } },
      data: { completed: false },
    })
  })
})

describe('CampaignTrackerTasksService.completeCampaignStoryTaskIfDone', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })

  // This is what makes the tracker the one place to trust: the story is
  // finished elsewhere, and the task has to reflect that on the next read
  // rather than at the next generation.
  it('ticks the open row when the story is now complete', async () => {
    h.prisma.campaignTrackerTask.count.mockResolvedValue(1)
    h.storyState.read.mockResolvedValue({ complete: true })
    h.prisma.campaignTrackerTask.updateMany.mockResolvedValue({ count: 1 })

    await expect(
      h.service.completeCampaignStoryTaskIfDone(campaign()),
    ).resolves.toBe(true)
    expect(h.prisma.campaignTrackerTask.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ campaignId: 42, completed: false }),
      data: { completed: true },
    })
  })

  // The read is polled, so it must not pay for a story lookup it cannot use.
  it('does not read story state when there is no open row', async () => {
    h.prisma.campaignTrackerTask.count.mockResolvedValue(0)

    await expect(
      h.service.completeCampaignStoryTaskIfDone(campaign()),
    ).resolves.toBe(false)
    expect(h.storyState.read).not.toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.updateMany).not.toHaveBeenCalled()
  })

  it('leaves the row open while the story is unfinished', async () => {
    h.prisma.campaignTrackerTask.count.mockResolvedValue(1)
    h.storyState.read.mockResolvedValue({ complete: false })

    await expect(
      h.service.completeCampaignStoryTaskIfDone(campaign()),
    ).resolves.toBe(false)
    expect(h.prisma.campaignTrackerTask.updateMany).not.toHaveBeenCalled()
  })
})

describe('CampaignTrackerTasksService.reconcileBallotAccessTasks', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
    // The static rows already exist, so reconcile is past its pre-bootstrap
    // guard in every case below.
    h.prisma.campaignTrackerTask.count.mockResolvedValue(31)
  })

  const withStatus = (ballotStatus: string | null) =>
    campaign({ details: { raceId: 'race-abc' }, ballotStatus })

  it('removes the ballot-access rows once the candidate is on the ballot', async () => {
    await h.service.reconcileBallotAccessTasks(withStatus('on-ballot'))
    expect(h.prisma.campaignTrackerTask.deleteMany).toHaveBeenCalledWith({
      where: {
        campaignId: 42,
        isDefaultTask: true,
        title: { in: BALLOT_ACCESS_TASK_TITLES },
      },
    })
    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
  })

  it.each(['qualified-not-filed', 'considering', 'testing', null])(
    'adds the missing ballot-access rows for %s',
    async (status) => {
      await h.service.reconcileBallotAccessTasks(withStatus(status))
      expect(h.prisma.campaignTrackerTask.deleteMany).not.toHaveBeenCalled()
      const { data } = firstOrThrow(
        h.prisma.campaignTrackerTask.createMany.mock.calls,
      )[0]
      expect(data.map((row: { title: string }) => row.title).sort()).toEqual(
        [...BALLOT_ACCESS_TASK_TITLES].sort(),
      )
    },
  )

  it('adds only the rows that are missing', async () => {
    h.prisma.campaignTrackerTask.findMany.mockResolvedValueOnce([
      { title: BALLOT_ACCESS_TASK_TITLES[0] },
    ])
    await h.service.reconcileBallotAccessTasks(withStatus('considering'))
    const { data } = firstOrThrow(
      h.prisma.campaignTrackerTask.createMany.mock.calls,
    )[0]
    expect(data.map((row: { title: string }) => row.title)).toEqual([
      BALLOT_ACCESS_TASK_TITLES[1],
    ])
  })

  it('writes nothing when every ballot-access row is already there', async () => {
    h.prisma.campaignTrackerTask.findMany.mockResolvedValueOnce(
      BALLOT_ACCESS_TASK_TITLES.map((title) => ({ title })),
    )
    await h.service.reconcileBallotAccessTasks(withStatus('considering'))
    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.deleteMany).not.toHaveBeenCalled()
  })

  it('does nothing before the static rows are materialized', async () => {
    h.prisma.campaignTrackerTask.count.mockResolvedValue(0)
    await h.service.reconcileBallotAccessTasks(withStatus('on-ballot'))
    expect(h.prisma.campaignTrackerTask.deleteMany).not.toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
  })

  it('runs on every generation, so a later status change is picked up', async () => {
    await h.service.dispatchGeneration(withStatus('on-ballot'), 'weekly')
    expect(h.prisma.campaignTrackerTask.deleteMany).toHaveBeenCalled()
    expect(h.experimentRuns.dispatchRun).toHaveBeenCalledTimes(1)
  })
})

describe('CampaignTrackerTasksService.bootstrapForCampaign', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })

  it('claims the flag, materializes static rows, and dispatches initial when the claim wins', async () => {
    await h.service.bootstrapForCampaign(campaign())
    expect(h.prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
      where: { campaignId: 42, trackerBootstrapped: false },
      data: { trackerBootstrapped: true },
    })
    expect(h.prisma.campaignTrackerTask.createMany).toHaveBeenCalled()
    expect(h.experimentRuns.dispatchRun).toHaveBeenCalledTimes(1)
    expect(
      firstOrThrow(h.experimentRuns.dispatchRun.mock.calls)[0].params.mode,
    ).toBe('initial')
  })

  it('no-ops when the bootstrap flag is already claimed (concurrent completion)', async () => {
    h.prisma.campaignStrategy.updateMany.mockResolvedValueOnce({ count: 0 })
    await h.service.bootstrapForCampaign(campaign())
    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
    expect(h.experimentRuns.dispatchRun).not.toHaveBeenCalled()
  })

  it('does not re-create static rows when they already exist', async () => {
    h.prisma.campaignTrackerTask.count.mockResolvedValueOnce(31)
    await h.service.bootstrapForCampaign(campaign())
    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
  })

  const materializedRows = () =>
    firstOrThrow(h.prisma.campaignTrackerTask.createMany.mock.calls)[0]
      .data as { flowType?: CampaignTaskType | null; date: Date }[]
  const outreachRows = () =>
    materializedRows().filter(
      (r) =>
        r.flowType === CampaignTaskType.text ||
        r.flowType === CampaignTaskType.robocall,
    )

  it('materializes no outreach rows when the general election has passed', async () => {
    await h.service.bootstrapForCampaign(
      campaign({
        details: {
          raceId: 'race-abc',
          electionDate: '2024-11-05',
          state: 'NC',
        },
      }),
    )
    expect(materializedRows().length).toBeGreaterThan(0)
    expect(outreachRows()).toEqual([])
  })

  it('dates outreach off a future primary when the general election has passed', async () => {
    // A passed general reads as texting closed unless they already filed.
    h.prisma.tcrCompliance.findUnique.mockResolvedValueOnce({
      kickoffSentAt: new Date(),
      internalTestingAt: null,
    })
    await h.service.bootstrapForCampaign(
      campaign({
        details: {
          raceId: 'race-abc',
          electionDate: '2024-11-05',
          primaryElectionDate: '2099-03-03',
          state: 'NC',
        },
      }),
    )
    const rows = outreachRows()
    expect(rows).toHaveLength(7)
    expect(rows.map((r) => r.date)).toContainEqual(
      parseIsoDateAsUTC('2099-03-03'),
    )
  })

  it('releases the claim and rethrows when bootstrap work fails', async () => {
    h.prisma.campaignTrackerTask.createMany.mockRejectedValueOnce(
      new Error('db down'),
    )
    await expect(h.service.bootstrapForCampaign(campaign())).rejects.toThrow(
      'db down',
    )
    // claim flips false->true, then the failure resets it back to false
    expect(h.prisma.campaignStrategy.updateMany).toHaveBeenCalledTimes(2)
    expect(h.prisma.campaignStrategy.updateMany).toHaveBeenLastCalledWith({
      where: { campaignId: 42 },
      data: { trackerBootstrapped: false },
    })
  })
})

describe('CampaignTrackerTasksService.onExperimentRunCompleted', () => {
  let h: ReturnType<typeof makeService>
  const run = (over: Record<string, unknown> = {}) =>
    ({
      runId: 'run-1',
      status: ExperimentRunStatus.COMPLETED,
      experimentType: CAMPAIGN_TRACKER_EXPERIMENT_TYPE,
      organizationSlug: 'org-1',
      artifactBucket: 'bucket',
      artifactKey: 'key',
      ...over,
    }) as never
  beforeEach(() => {
    h = makeService()
  })

  it('ignores a non-COMPLETED run', async () => {
    await h.service.onExperimentRunCompleted(
      run({ status: ExperimentRunStatus.RUNNING }),
    )
    expect(h.s3.getFile).not.toHaveBeenCalled()
    expect(h.experimentRuns.markFailed).not.toHaveBeenCalled()
  })

  it('ignores a different experiment type', async () => {
    await h.service.onExperimentRunCompleted(
      run({ experimentType: 'opposition_research' }),
    )
    expect(h.s3.getFile).not.toHaveBeenCalled()
  })

  it('marks failed and throws when the run has no artifact location', async () => {
    await expect(
      h.service.onExperimentRunCompleted(run({ artifactKey: null })),
    ).rejects.toThrow()
    expect(h.experimentRuns.markFailed).toHaveBeenCalledWith(
      'run-1',
      expect.stringContaining('artifact'),
    )
  })

  const artifact = () =>
    JSON.stringify({
      generated_at: '2026-06-24T00:00:00Z',
      tasks: [
        {
          kind: 'task',
          title: 'Knock doors',
          description: 'go',
          phase: 'active',
          channel: 'doorKnocking',
        },
        {
          kind: 'event',
          title: 'Festival',
          description: 'meet voters',
          phase: 'active',
          channel: 'event',
          date: '2026-07-11',
          url: 'https://x.test',
        },
      ],
    })

  it('appends a new generation without deleting prior rows', async () => {
    h.s3.getFile.mockResolvedValueOnce(artifact())
    await h.service.onExperimentRunCompleted(run())

    // Append, not replace — completion on prior generations survives.
    expect(h.prisma.campaignTrackerTask.deleteMany).not.toHaveBeenCalled()
    const created = firstOrThrow(
      h.prisma.campaignTrackerTask.createMany.mock.calls,
    )[0].data
    expect(created).toHaveLength(2)
    expect(created[0].isDefaultTask).toBe(false)
    // first generation when none exist yet
    expect(created[0].week).toBe(1)
    expect(created[1].link).toBe('https://x.test')
    // event keeps its real date
    expect(created[1].date).toEqual(new Date('2026-07-11T00:00:00.000Z'))
  })

  it('stamps the next generation index when prior generations exist', async () => {
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({ week: 2 })
    h.s3.getFile.mockResolvedValueOnce(artifact())
    await h.service.onExperimentRunCompleted(run())
    const created = firstOrThrow(
      h.prisma.campaignTrackerTask.createMany.mock.calls,
    )[0].data
    expect(created.every((r: { week: number }) => r.week === 3)).toBe(true)
  })

  describe('Slack notification on generation (Pro only)', () => {
    const weekTasks = [
      {
        id: 'k1',
        title: 'Knock doors',
        date: new Date('2026-07-13'),
        flowType: 'doorKnocking',
      },
      {
        id: 's1',
        title: 'Send intro text',
        date: new Date('2026-07-14'),
        flowType: 'text',
      },
    ]

    it('posts the week to casClickupTasks for a Pro weekly regen', async () => {
      // prior dynamic rows exist → generation 2 → a weekly regen, not bootstrap
      h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({ week: 1 })
      h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
      h.prisma.campaignTrackerTask.findMany.mockResolvedValueOnce(weekTasks)
      h.s3.getFile.mockResolvedValueOnce(artifact())

      await h.service.onExperimentRunCompleted(run())

      expect(h.slack.message).toHaveBeenCalledTimes(1)
      const [message, channel] = firstOrThrow(h.slack.message.mock.calls)
      expect(channel).toBe(SlackChannel.casClickupTasks)
      const text = message.blocks[0].text.text
      expect(text).toContain('Weekly campaign tasks generated')
      expect(text).toContain('Jordan Nguyen')
      expect(text).toContain('hs-9')
      // UTC-midnight instants render as their calendar date in any process TZ
      expect(text).toContain('DOORKNOCKING: Knock doors (Jul 13)')
      expect(text).toContain('TEXT: Send intro text (Jul 14)')
    })

    it('notifies with the first-week title on the initial generation', async () => {
      // no prior dynamic rows → generation 1 → initial bootstrap
      h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
      h.prisma.campaignTrackerTask.findMany.mockResolvedValueOnce(weekTasks)
      h.s3.getFile.mockResolvedValueOnce(artifact())

      await h.service.onExperimentRunCompleted(run())

      expect(h.slack.message).toHaveBeenCalledTimes(1)
      const text = firstOrThrow(h.slack.message.mock.calls)[0].blocks[0].text
        .text
      expect(text).toContain('Campaign tracker launched')
    })

    it('does not notify a non-Pro campaign', async () => {
      // campaign.findUnique defaults to isPro: false
      h.s3.getFile.mockResolvedValueOnce(artifact())
      await h.service.onExperimentRunCompleted(run())
      expect(h.slack.message).not.toHaveBeenCalled()
    })

    it('keeps the run successful when the Slack post fails', async () => {
      h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
      h.prisma.campaignTrackerTask.findMany.mockResolvedValueOnce(weekTasks)
      h.s3.getFile.mockResolvedValueOnce(artifact())
      h.slack.message.mockRejectedValueOnce(new Error('slack down'))

      await expect(
        h.service.onExperimentRunCompleted(run()),
      ).resolves.toBeUndefined()
      // rows were committed and the run was not marked failed
      expect(h.prisma.campaignTrackerTask.createMany).toHaveBeenCalled()
      expect(h.experimentRuns.markFailed).not.toHaveBeenCalled()
    })
  })

  it('fail-closed: a bad artifact marks failed and rethrows', async () => {
    h.s3.getFile.mockResolvedValueOnce(null)
    await expect(h.service.onExperimentRunCompleted(run())).rejects.toThrow()
    expect(h.experimentRuns.markFailed).toHaveBeenCalledWith(
      'run-1',
      expect.any(String),
    )
    expect(h.prisma.campaignTrackerTask.createMany).not.toHaveBeenCalled()
  })

  it('no-ops when the campaign is not found', async () => {
    h.prisma.campaign.findFirst.mockResolvedValueOnce(null)
    await h.service.onExperimentRunCompleted(run())
    expect(h.s3.getFile).not.toHaveBeenCalled()
    expect(h.prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('CampaignTrackerTasksService.notifyProUpgrade', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })

  it('posts the earliest incomplete task window to casClickupTasks for Pro', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
    // The window is anchored to the earliest incomplete task, not the clock.
    // findFirst: earliest incomplete, then the latest dynamic generation (guard
    // + postCampaignWeekToSlack), which must be non-null to send.
    h.prisma.campaignTrackerTask.findFirst
      .mockResolvedValueOnce({ date: new Date('2026-07-06') })
      .mockResolvedValue({ week: 2 })
    h.prisma.campaignTrackerTask.findMany.mockResolvedValueOnce([
      {
        id: 't1',
        title: 'Door knock',
        date: new Date('2026-07-06'),
        flowType: 'doorKnocking',
      },
    ])
    const result = await h.service.notifyProUpgrade(42)

    expect(result).toBe(true)
    expect(h.slack.message).toHaveBeenCalledTimes(1)
    const [message, channel] = firstOrThrow(h.slack.message.mock.calls)
    expect(channel).toBe(SlackChannel.casClickupTasks)
    const text = message.blocks[0].text.text
    expect(text).toContain('Pro upgrade')
    expect(text).toContain('Door knock')
  })

  it('does nothing and returns false when there are no incomplete tasks', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
    // findFirst (earliest incomplete task) defaults to null
    const result = await h.service.notifyProUpgrade(42)
    expect(result).toBe(false)
    expect(h.slack.message).not.toHaveBeenCalled()
  })

  it('does not post before the first dynamic generation and returns false', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
    // Static tasks are materialized (earliest exists) but no dynamic generation
    // has landed yet, so the pro-upgrade post is skipped: notifyTasksGenerated
    // announces the first week when generation 1 completes.
    h.prisma.campaignTrackerTask.findFirst
      .mockResolvedValueOnce({ date: new Date('2026-07-06') })
      .mockResolvedValueOnce(null)
    const result = await h.service.notifyProUpgrade(42)
    expect(result).toBe(false)
    expect(h.slack.message).not.toHaveBeenCalled()
  })

  it('does nothing for a non-Pro campaign', async () => {
    // findUnique defaults to isPro: false
    await h.service.notifyProUpgrade(42)
    expect(h.slack.message).not.toHaveBeenCalled()
  })
})

// The one-shot outreach-schedule post: the legacy plan-created message the
// ClickUp automation parses into voter-contact tasks, now also sent for
// tracker-cohort campaigns. Fires after the week post on generation and on
// Pro upgrade, claimed via campaignStrategy.outreachSlackPostedAt so the two
// triggers can't both post.
describe('CampaignTrackerTasksService outreach schedule CAS post', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })

  const weekTasks = [
    {
      id: 'k1',
      title: 'Knock doors',
      date: new Date('2026-07-13'),
      flowType: 'doorKnocking',
    },
  ]
  // UTC-midnight instants, as materializeStaticTasks stores them. The message
  // must render the calendar date regardless of process timezone.
  const outreachRows = [
    {
      id: 'o1',
      title: 'Introduction Text',
      date: new Date('2026-09-08T00:00:00Z'),
      flowType: 'text',
    },
    {
      id: 'o2',
      title: 'Election Day Reminder Robocall',
      date: new Date('2026-11-02T00:00:00Z'),
      flowType: 'robocall',
    },
  ]

  const runGeneration = async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
    h.prisma.campaignTrackerTask.findMany
      .mockResolvedValueOnce(weekTasks)
      .mockResolvedValueOnce(outreachRows)
    h.s3.getFile.mockResolvedValueOnce(
      JSON.stringify({
        generated_at: '2026-06-24T00:00:00Z',
        tasks: [
          {
            kind: 'task',
            title: 'Knock doors',
            description: 'go',
            phase: 'active',
            channel: 'doorKnocking',
          },
        ],
      }),
    )
    await h.service.onExperimentRunCompleted({
      runId: 'run-1',
      status: ExperimentRunStatus.COMPLETED,
      experimentType: CAMPAIGN_TRACKER_EXPERIMENT_TYPE,
      organizationSlug: 'org-1',
      artifactBucket: 'bucket',
      artifactKey: 'key',
    } as never)
  }

  it('posts the schedule in the plan-created format after the week post', async () => {
    await runGeneration()

    expect(h.slack.message).toHaveBeenCalledTimes(2)
    const [message, channel] = h.slack.message.mock.calls[1]!
    expect(channel).toBe(SlackChannel.casClickupTasks)
    const text = message.blocks[0].text.text
    expect(text).toContain(':white_check_mark: *AI Campaign Plan Created*')
    expect(text).toContain('Candidate: Jordan Nguyen')
    expect(text).toContain('HubSpot ID: hs-9')
    expect(text).toContain('*Outreach Tasks (2):*')
    // Dates come from the stored UTC-midnight instants, never the process TZ.
    expect(text).toContain('- TEXT: Introduction Text (Due: Sep 8, 2026)')
    expect(text).toContain(
      '- ROBOCALL: Election Day Reminder Robocall (Due: Nov 2, 2026)',
    )
    expect(h.prisma.campaignStrategy.updateMany).toHaveBeenCalledWith({
      where: { campaignId: 42, outreachSlackPostedAt: null },
      data: { outreachSlackPostedAt: expect.any(Date) },
    })
  })

  it('skips the schedule post when the claim is already taken', async () => {
    h.prisma.campaignStrategy.updateMany.mockResolvedValueOnce({ count: 0 })
    await runGeneration()

    expect(h.slack.message).toHaveBeenCalledTimes(1)
    const text = firstOrThrow(h.slack.message.mock.calls)[0].blocks[0].text.text
    expect(text).not.toContain('AI Campaign Plan Created')
  })

  it('releases the claim when the Slack send fails', async () => {
    // The real SlackService swallows errors and resolves undefined.
    h.slack.message.mockResolvedValueOnce('ok').mockResolvedValueOnce(undefined)
    await runGeneration()

    expect(h.prisma.campaignStrategy.updateMany).toHaveBeenLastCalledWith({
      where: { campaignId: 42 },
      data: { outreachSlackPostedAt: null },
    })
  })

  it('posts the schedule after the pro-upgrade week post', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
    h.prisma.campaignTrackerTask.findFirst
      .mockResolvedValueOnce({ date: new Date('2026-07-06') })
      .mockResolvedValue({ week: 2 })
    h.prisma.campaignTrackerTask.findMany
      .mockResolvedValueOnce(weekTasks)
      .mockResolvedValueOnce(outreachRows)

    const result = await h.service.notifyProUpgrade(42)

    expect(result).toBe(true)
    expect(h.slack.message).toHaveBeenCalledTimes(2)
    const text = h.slack.message.mock.calls[1]![0].blocks[0].text.text
    expect(text).toContain('AI Campaign Plan Created')
    expect(text).toContain('- TEXT: Introduction Text (Due: Sep 8, 2026)')
  })

  it('does not claim or post when the campaign has no outreach rows', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(proCampaign())
    h.prisma.campaignTrackerTask.findMany
      .mockResolvedValueOnce(weekTasks)
      // outreach fetch finds nothing (e.g. lost primary tore the rows down)
      .mockResolvedValueOnce([])
    h.s3.getFile.mockResolvedValueOnce(
      JSON.stringify({
        generated_at: '2026-06-24T00:00:00Z',
        tasks: [
          {
            kind: 'task',
            title: 'Knock doors',
            description: 'go',
            phase: 'active',
            channel: 'doorKnocking',
          },
        ],
      }),
    )
    await h.service.onExperimentRunCompleted({
      runId: 'run-1',
      status: ExperimentRunStatus.COMPLETED,
      experimentType: CAMPAIGN_TRACKER_EXPERIMENT_TYPE,
      organizationSlug: 'org-1',
      artifactBucket: 'bucket',
      artifactKey: 'key',
    } as never)

    expect(h.slack.message).toHaveBeenCalledTimes(1)
    expect(h.prisma.campaignStrategy.updateMany).not.toHaveBeenCalled()
  })
})

// The CAS Slack message must scope tasks exactly like the weekly digest
// (fetchTrackerDigestRows): latest dynamic generation + deterministic
// text/robocall outreach, GOTV-gated to the 30-day window. These assert the
// Prisma `where` the query builds; the digest's matching SQL is covered by its
// integration test. Fixed clock so the GOTV window is deterministic.
describe('CampaignTrackerTasksService Slack query scoping', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const runProUpgrade = async (electionDate: string) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-01T12:00:00Z'))
    h.prisma.campaign.findUnique.mockResolvedValueOnce(
      proCampaign({ details: { electionDate } }),
    )
    // findFirst: earliest incomplete task, then the latest generation (fetched
    // for the guard and again inside postCampaignWeekToSlack).
    h.prisma.campaignTrackerTask.findFirst
      .mockResolvedValueOnce({ date: new Date('2026-07-06') })
      .mockResolvedValue({ week: 3 })
    h.prisma.campaignTrackerTask.findMany.mockResolvedValueOnce([])
    await h.service.notifyProUpgrade(42)
    return firstOrThrow(h.prisma.campaignTrackerTask.findMany.mock.calls)[0]
      .where
  }

  it('gates default rows to text/robocall outreach and scopes dynamic rows to the latest generation, plus any the candidate moved', async () => {
    const where = await runProUpgrade('2026-11-03')
    expect(where.OR).toEqual([
      {
        isDefaultTask: true,
        flowType: { in: [CampaignTaskType.text, CampaignTaskType.robocall] },
      },
      { isDefaultTask: false, week: 3 },
      { isDefaultTask: false, rescheduledAt: { not: null } },
    ])
  })

  it('suppresses GOTV-phase tasks when the election is more than 30 days out', async () => {
    const where = await runProUpgrade('2026-11-03')
    expect(where.NOT).toEqual({ phase: 'gotv' })
  })

  it('stops suppressing GOTV-phase tasks once the election is within 30 days', async () => {
    const where = await runProUpgrade('2026-07-15')
    expect(where.NOT).toBeUndefined()
  })
})

describe('CampaignTrackerTasksService.completeTask', () => {
  let h: ReturnType<typeof makeService>
  const caller = { id: 42, userId: 7 } as never
  beforeEach(() => {
    h = makeService()
  })

  it('marks the task completed without voter contact', async () => {
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({
      id: 't1',
      completed: false,
    })
    await h.service.completeTask(caller, 't1')
    expect(h.prisma.$transaction).not.toHaveBeenCalled()
    expect(h.prisma.campaignUpdateHistory.create).not.toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { completed: true },
    })
  })

  it('logs history and bumps reported goals with voter contact', async () => {
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({
      id: 't1',
      completed: false,
    })
    await h.service.completeTask(caller, 't1', {
      type: 'text',
      quantity: 5,
    } as never)
    expect(h.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 10_000,
      timeout: 15_000,
    })
    expect(h.prisma.$executeRaw).toHaveBeenCalled()
    expect(h.prisma.campaignUpdateHistory.create).toHaveBeenCalled()
    expect(h.prisma.campaign.update).toHaveBeenCalled()
    expect(h.prisma.campaignTrackerTask.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { completed: true, updateHistoryId: 99 },
    })
  })

  it('is idempotent when the task is already completed', async () => {
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({
      id: 't1',
      completed: true,
    })
    await h.service.completeTask(caller, 't1')
    expect(h.prisma.campaignTrackerTask.update).not.toHaveBeenCalled()
  })

  it('throws when the task is not found', async () => {
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce(null)
    await expect(h.service.completeTask(caller, 'missing')).rejects.toThrow()
  })
})

describe('CampaignTrackerTasksService.unCompleteTask', () => {
  let h: ReturnType<typeof makeService>
  const caller = { id: 42 } as never
  beforeEach(() => {
    h = makeService()
  })

  it('clears completion and reverses the logged history', async () => {
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({
      id: 't1',
      completed: true,
      updateHistoryId: 99,
    })
    h.prisma.campaign.findUniqueOrThrow.mockResolvedValueOnce({
      id: 42,
      data: { reportedVoterGoals: { text: 5 } },
    })
    await h.service.unCompleteTask(caller, 't1')
    expect(h.prisma.campaignUpdateHistory.delete).toHaveBeenCalledWith({
      where: { id: 99 },
    })
    expect(h.prisma.campaignTrackerTask.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { completed: false, updateHistoryId: null },
    })
  })

  it('is idempotent when the task is not completed', async () => {
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({
      id: 't1',
      completed: false,
    })
    await h.service.unCompleteTask(caller, 't1')
    expect(h.prisma.campaignTrackerTask.update).not.toHaveBeenCalled()
  })
})

describe('CampaignTrackerTasksService.generateNow', () => {
  let h: ReturnType<typeof makeService>
  beforeEach(() => {
    h = makeService()
  })

  const withUser = {
    id: 42,
    organizationSlug: 'org-1',
    details: {
      raceId: 'race-abc',
      electionDate: '2026-11-03',
      state: 'NC',
      city: 'Asheville',
    },
    user: { clerkId: 'clk_1', firstName: 'Jordan', lastName: 'Nguyen' },
  }

  it('dispatches in initial mode when no dynamic generation exists', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(withUser)
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce(null)
    await h.service.generateNow({ id: 42 } as never)
    expect(h.experimentRuns.dispatchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        type: CAMPAIGN_TRACKER_EXPERIMENT_TYPE,
        params: expect.objectContaining({ mode: 'initial' }),
      }),
    )
  })

  it('dispatches in weekly mode once a dynamic generation exists', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(withUser)
    h.prisma.campaignTrackerTask.findFirst.mockResolvedValueOnce({ id: 'd1' })
    await h.service.generateNow({ id: 42 } as never)
    expect(h.experimentRuns.dispatchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ mode: 'weekly' }),
      }),
    )
  })

  it('throws and does not dispatch when the campaign is missing', async () => {
    h.prisma.campaign.findUnique.mockResolvedValueOnce(null)
    await expect(h.service.generateNow({ id: 999 } as never)).rejects.toThrow()
    expect(h.experimentRuns.dispatchRun).not.toHaveBeenCalled()
  })
})

// The append is a real transaction with a real advisory lock, and the result
// job is at-least-once (an SQS redelivery, a retried consumer). It runs
// against the booted app and the test database rather than the mocked client
// above, because a mocked $transaction has no lock, no isolation and no
// rollback: the race and the lock are the things under test.
describe('CampaignTrackerTasksService append against the database', () => {
  const db = useTestService()

  const DB_ARTIFACT: z.infer<typeof trackerArtifactSchema> = {
    generated_at: '2026-11-26T00:00:00Z',
    tasks: [
      {
        kind: 'task',
        catalog_id: 'get-ein',
        title: 'Get your EIN',
        description: 'Apply for your federal tax ID.',
        phase: 'preLaunch',
        channel: 'general',
        date: null,
        address: null,
        url: null,
      },
      {
        kind: 'event',
        catalog_id: null,
        title: 'Ward 2 town hall',
        description: 'Meet the neighbors.',
        phase: 'active',
        channel: 'event',
        date: '2026-12-05',
        address: null,
        url: 'https://example.test/event',
      },
    ],
  }

  const seedCampaign = async () => {
    const slug = `tracker-source-run-${randomUUID()}`
    await db.prisma.organization.create({
      data: { slug, ownerId: db.user.id },
    })
    return db.prisma.campaign.create({
      data: {
        userId: db.user.id,
        slug,
        organizationSlug: slug,
        isActive: true,
        details: { electionDate: '2099-11-03' },
      },
    })
  }

  const dynamicRows = (campaignId: number) =>
    db.prisma.campaignTrackerTask.findMany({
      where: { campaignId, isDefaultTask: false },
      orderBy: [{ week: 'asc' }, { title: 'asc' }],
    })

  const pmfRun = (organizationSlug: string, runId = `run-${randomUUID()}`) =>
    ({
      runId,
      status: ExperimentRunStatus.COMPLETED,
      experimentType: CAMPAIGN_TRACKER_EXPERIMENT_TYPE,
      organizationSlug,
      artifactBucket: 'bucket',
      artifactKey: 'key',
    }) as never

  // Restored per test rather than via vi.restoreAllMocks(): the harness stubs
  // session verification and the election lookups with spies of its own, and
  // restoring all mocks tears those down for every test that follows.
  const spies: Array<{ mockRestore: () => void }> = []
  const spyOnGetFile = () => {
    const spy = vi.spyOn(db.app.get(S3Service), 'getFile')
    spies.push(spy)
    return spy
  }
  const stubArtifact = (artifact: unknown = DB_ARTIFACT) =>
    spyOnGetFile().mockResolvedValue(JSON.stringify(artifact))

  // The run's artifact read is a step both deliveries pass before the stamp
  // check, so a barrier there makes the overlap a certainty rather than a
  // guess. The trigger then holds the first insert inside its transaction
  // while the second delivery reaches the stamp read: without the advisory
  // lock that read finds nothing, and both deliveries append a generation.
  const holdAppendsOpen = async () => {
    await db.prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_slow_tracker_append() RETURNS trigger AS $$
      BEGIN PERFORM pg_sleep(0.3); RETURN NULL; END;
      $$ LANGUAGE plpgsql
    `)
    await db.prisma.$executeRawUnsafe(`
      CREATE TRIGGER test_slow_tracker_append
      BEFORE INSERT ON campaign_tracker_tasks
      FOR EACH STATEMENT EXECUTE FUNCTION test_slow_tracker_append()
    `)
  }

  // DDL outlives the row cleanup between tests.
  afterEach(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore()
    await db.prisma.$executeRawUnsafe(
      'DROP TRIGGER IF EXISTS test_slow_tracker_append ON campaign_tracker_tasks',
    )
  })

  // A generation completes two ways: gp-api's engine calls onTrackerArtifact
  // with the run's own output, the PMF Engine's result consumer appends from
  // the S3 artifact. Both are the product's, so a rollback either way has to
  // land the same rows.
  it('writes the same rows on either completion path', async () => {
    const fromGpApi = await seedCampaign()
    const fromPmf = await seedCampaign()
    stubArtifact()
    const tracker = db.app.get(CampaignTrackerTasksService)

    await tracker.onTrackerArtifact(
      {
        runId: `run-${randomUUID()}`,
        organizationSlug: fromGpApi.organizationSlug ?? '',
      },
      DB_ARTIFACT,
    )
    await tracker.onExperimentRunCompleted(
      pmfRun(fromPmf.organizationSlug ?? ''),
    )

    // Everything but the row's own identity: two campaigns' rows differ by id,
    // campaign and the run they came from, and the content is what must match.
    const content = ({
      title,
      description,
      phase,
      flowType,
      week,
      date,
      link,
      isDefaultTask,
      completed,
    }: CampaignTrackerTask) => ({
      title,
      description,
      phase,
      flowType,
      week,
      date: date.toISOString(),
      link,
      isDefaultTask,
      completed,
    })
    expect((await dynamicRows(fromGpApi.id)).map(content)).toEqual(
      (await dynamicRows(fromPmf.id)).map(content),
    )
  })

  it('stamps its rows with the run that produced them', async () => {
    const campaign = await seedCampaign()
    stubArtifact()
    const runId = `run-${randomUUID()}`

    await db.app
      .get(CampaignTrackerTasksService)
      .onExperimentRunCompleted(pmfRun(campaign.organizationSlug ?? '', runId))

    const rows = await dynamicRows(campaign.id)
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.sourceRunId === runId)).toBe(true)
    expect(new Set(rows.map((row) => row.week))).toEqual(new Set([1]))
  })

  // Two real deliveries of one run at once, which is what the at-least-once
  // guarantee actually produces. Exactly one generation lands.
  it('appends one generation when two deliveries of the same run race', async () => {
    const campaign = await seedCampaign()
    await holdAppendsOpen()
    const runId = `run-${randomUUID()}`
    const run = pmfRun(campaign.organizationSlug ?? '', runId)

    let arrived = 0
    let releaseBoth: () => void = () => undefined
    const bothArrived = new Promise<void>((resolve) => {
      releaseBoth = resolve
    })
    spyOnGetFile().mockImplementation(async () => {
      arrived += 1
      if (arrived === 2) releaseBoth()
      await bothArrived
      return JSON.stringify(DB_ARTIFACT)
    })

    const tracker = db.app.get(CampaignTrackerTasksService)
    await Promise.all([
      tracker.onExperimentRunCompleted(run),
      tracker.onExperimentRunCompleted(run),
    ])

    const rows = await dynamicRows(campaign.id)
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map((row) => row.week))).toEqual(new Set([1]))
    expect(new Set(rows.map((row) => row.sourceRunId))).toEqual(
      new Set([runId]),
    )
  })

  it('appends nothing the second time the same run delivers', async () => {
    const campaign = await seedCampaign()
    stubArtifact()
    const run = pmfRun(campaign.organizationSlug ?? '')
    const tracker = db.app.get(CampaignTrackerTasksService)

    await tracker.onExperimentRunCompleted(run)
    await tracker.onExperimentRunCompleted(run)

    expect(await dynamicRows(campaign.id)).toHaveLength(2)
  })

  // Reaching the same state the lock produces, without racing for it: the first
  // delivery's rows are down, so the second one's read finds the stamp.
  it('skips a run whose rows an earlier delivery already committed', async () => {
    const campaign = await seedCampaign()
    stubArtifact()
    const runId = `run-${randomUUID()}`
    await db.prisma.campaignTrackerTask.create({
      data: {
        campaignId: campaign.id,
        title: 'Get your EIN',
        description: 'Apply for your federal tax ID.',
        week: 1,
        date: new Date('2099-01-05T00:00:00.000Z'),
        isDefaultTask: false,
        sourceRunId: runId,
      },
    })

    await db.app
      .get(CampaignTrackerTasksService)
      .onExperimentRunCompleted(pmfRun(campaign.organizationSlug ?? '', runId))

    expect(await dynamicRows(campaign.id)).toHaveLength(1)
  })

  // A different run is the next generation, not a replay: appending a new week
  // beside the previous one is the weekly cron's whole job.
  it('appends the next generation for a different run', async () => {
    const campaign = await seedCampaign()
    stubArtifact()
    const tracker = db.app.get(CampaignTrackerTasksService)

    await tracker.onExperimentRunCompleted(
      pmfRun(campaign.organizationSlug ?? ''),
    )
    await tracker.onExperimentRunCompleted(
      pmfRun(campaign.organizationSlug ?? ''),
    )

    const rows = await dynamicRows(campaign.id)
    expect(rows).toHaveLength(4)
    expect(new Set(rows.map((row) => row.week))).toEqual(new Set([1, 2]))
  })

  it('appends nothing when onTrackerArtifact runs again for the same run', async () => {
    const campaign = await seedCampaign()
    const tracker = db.app.get(CampaignTrackerTasksService)
    const run = {
      runId: `run-${randomUUID()}`,
      organizationSlug: campaign.organizationSlug ?? '',
    }

    await tracker.onTrackerArtifact(run, DB_ARTIFACT)
    await tracker.onTrackerArtifact(run, DB_ARTIFACT)

    expect(await dynamicRows(campaign.id)).toHaveLength(2)
  })
})
