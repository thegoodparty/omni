import { HttpStatus } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import {
  AUTH_PROVIDER_TOKEN,
  type AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import {
  AgentMessageRole,
  AgentRunStatus,
  type Prisma,
} from '@/generated/prisma'
import { seedArchivedAgentRun } from '@/shared/test-utils/archivedAgentRun.test-util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { MCP_TOOL_KEY } from '@/mcp/decorators/McpTool.decorator'
import { AdminAgentRunsController } from './adminAgentRuns.controller'

const service = useTestService()
const path = '/v1/admin/agent-runs'
const headers = { Authorization: 'Bearer mt_test' }
const org = "archive's-org"
const campaignId = 42
const spies: Array<{ mockRestore: () => void }> = []
const track = <S extends { mockRestore: () => void }>(spy: S): S => {
  spies.push(spy)
  return spy
}
const asMachine = () =>
  track(
    vi.spyOn(
      service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
      'verifyM2MToken',
    ),
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })

const seedOrg = (slug = org) =>
  service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })

const seedProCampaign = async () => {
  await seedOrg()
  await service.prisma.campaign.create({
    data: {
      id: campaignId,
      slug: org,
      organizationSlug: org,
      userId: service.user.id,
      isPro: true,
    },
  })
}

const seedNative = (
  overrides: Partial<Prisma.AgentRunUncheckedCreateInput> = {},
) =>
  service.prisma.agentRun.create({
    data: {
      organizationSlug: org,
      agentName: 'compliance_setup',
      status: AgentRunStatus.completed,
      input: {
        campaignId,
        candidateLastName: 'Lovelace',
        resumeAttempts: 2,
      },
      manifest: {},
      shapeHash: 'fixture',
      ...overrides,
    },
  })

afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()))

describe('/v1/admin/agent-runs', () => {
  it('rejects session users on every endpoint and exposes no MCP tool', async () => {
    expect((await service.client.get(path)).status).toBe(HttpStatus.FORBIDDEN)
    expect((await service.client.get(`${path}/historical`)).status).toBe(
      HttpStatus.FORBIDDEN,
    )
    expect(
      (await service.client.post(`${path}/historical/retry`, {})).status,
    ).toBe(HttpStatus.FORBIDDEN)
    for (const action of ['list', 'detail', 'retry'] as const) {
      expect(
        Reflect.getMetadata(
          MCP_TOOL_KEY,
          AdminAgentRunsController.prototype[action],
        ),
      ).toBeUndefined()
    }
  })

  it('filters and paginates a merged archive/native window, with inclusive dates', async () => {
    asMachine()
    await seedProCampaign()
    await seedOrg('other-org')
    const older = new Date('2026-05-01T00:00:00Z')
    const newer = new Date('2026-05-02T00:00:00Z')
    const archived = await seedArchivedAgentRun(service.prisma, org, {
      createdAt: older,
      params: {
        campaign_id: campaignId,
        candidate_first_name: 'Ada',
        candidate_last_name: 'Lovelace',
      },
    })
    const native = await seedNative({ createdAt: newer })
    await seedArchivedAgentRun(service.prisma, org, {
      status: 'FAILED',
      createdAt: older,
    })
    await seedArchivedAgentRun(service.prisma, org, {
      experimentType: 'meeting_briefing',
      createdAt: newer,
    })
    await seedArchivedAgentRun(service.prisma, 'other-org', {
      createdAt: newer,
    })
    await seedArchivedAgentRun(service.prisma, org, {
      createdAt: new Date('2026-05-03T00:00:00Z'),
    })

    const query = {
      experimentType: 'compliance_setup',
      organizationSlug: org,
      status: 'COMPLETED',
      createdAfter: older.toISOString(),
      createdBefore: newer.toISOString(),
      limit: 1,
    }
    const first = await service.client.get(path, { headers, params: query })
    const second = await service.client.get(path, {
      headers,
      params: { ...query, offset: 1 },
    })
    expect(first.status).toBe(HttpStatus.OK)
    expect(first.data.meta).toEqual({ total: 2, limit: 1, offset: 0 })
    expect(first.data.data).toMatchObject([
      { runId: native.id, status: 'COMPLETED' },
    ])
    expect(second.status).toBe(HttpStatus.OK)
    expect(second.data.meta).toEqual({ total: 2, limit: 1, offset: 1 })
    expect(second.data.data).toMatchObject([
      {
        runId: archived.runId,
        status: 'COMPLETED',
        candidate: { firstName: 'Ada', lastName: 'Lovelace', campaignId },
      },
    ])

    const parked = await seedArchivedAgentRun(service.prisma, org, {
      status: 'AWAITING_RESUME',
    })
    await seedNative({ status: AgentRunStatus.running })
    const awaiting = await service.client.get(path, {
      headers,
      params: { ...query, status: 'AWAITING_RESUME', createdBefore: undefined },
    })
    expect(awaiting.data.meta.total).toBe(1)
    expect(awaiting.data.data).toMatchObject([{ runId: parked.runId }])
  })

  it.each([
    'meeting_schedule',
    'meeting_briefing',
    'top_community_issues',
    'trending_issues',
  ])(
    'keeps the elected-office %s list archive-only, with its original run ID',
    async (experimentType) => {
      asMachine()
      await seedOrg()
      const older = await seedArchivedAgentRun(service.prisma, org, {
        experimentType,
        createdAt: new Date('2026-05-01T00:00:00Z'),
      })
      await seedArchivedAgentRun(service.prisma, org, {
        experimentType,
        createdAt: new Date('2026-05-02T00:00:00Z'),
      })
      const native = await seedNative({ agentName: experimentType })
      const res = await service.client.get(path, {
        headers,
        params: { experimentType, organizationSlug: org, limit: 1, offset: 1 },
      })
      expect(res.status).toBe(HttpStatus.OK)
      expect(res.data.meta).toEqual({ total: 2, limit: 1, offset: 1 })
      expect(res.data.data).toMatchObject([
        { runId: older.runId, candidate: null },
      ])
      expect(
        (await service.client.get(`${path}/${native.id}`, { headers })).status,
      ).toBe(HttpStatus.NOT_FOUND)
    },
  )

  it.each([
    {
      rawArtifact: '{"stage":"done"}',
      artifact: { stage: 'done' },
      log: 'old transcript',
    },
    { rawArtifact: '{not json', artifact: null, log: undefined },
    { rawArtifact: undefined, artifact: null, log: undefined },
  ])(
    'reads the saved S3 pointer and legacy transcript even without a source row',
    async ({ rawArtifact, artifact, log }) => {
      asMachine()
      await seedOrg()
      const artifactBucket = 'old-artifacts'
      const artifactKey = 'old/custom/key.json'
      const { runId } = await seedArchivedAgentRun(service.prisma, org, {
        experimentType: 'meeting_briefing',
        artifactBucket,
        artifactKey,
      })
      const getFile = track(vi.spyOn(service.app.get(S3Service), 'getFile'))
        .mockResolvedValueOnce(rawArtifact)
        .mockResolvedValueOnce(log)

      const res = await service.client.get(`${path}/${runId}`, { headers })
      expect(res.status).toBe(HttpStatus.OK)
      expect(res.data).toMatchObject({
        run: { runId, artifactBucket, artifactKey, status: 'COMPLETED' },
        artifact,
        conversationLog: log ?? null,
      })
      expect(getFile.mock.calls).toEqual([
        [artifactBucket, artifactKey],
        [
          artifactBucket,
          `meeting_briefing/${runId}/logs/workspace/conversation.log`,
        ],
      ])
    },
  )

  it('uses the archive first for detail and loses the history when the org is deleted', async () => {
    asMachine()
    await seedProCampaign()
    const { runId } = await seedArchivedAgentRun(service.prisma, org, {
      status: 'FAILED',
    })
    await seedNative({ id: runId })
    await service.prisma.$executeRaw`
      UPDATE staff_agent_history.archived_run
      SET duration_seconds = 12.5, cost_usd = 0.42, stage = 'submit',
          data_quality = 'partial', resume_attempts = 3
      WHERE run_id = ${runId}
    `
    const res = await service.client.get(`${path}/${runId}`, { headers })
    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      run: {
        runId,
        status: 'FAILED',
        durationSeconds: 12.5,
        costUsd: 0.42,
        stage: 'submit',
        dataQuality: 'partial',
        resumeAttempts: 3,
      },
      artifact: null,
      conversationLog: null,
    })
    await service.prisma.organization.delete({ where: { slug: org } })
    expect(
      (await service.client.get(`${path}/${runId}`, { headers })).status,
    ).toBe(HttpStatus.NOT_FOUND)
  })

  it('reads native compliance artifacts and ordered text messages without S3', async () => {
    asMachine()
    await seedProCampaign()
    const run = await seedNative({ artifact: { outcome: 'wait' } })
    await service.prisma.agentMessage.createMany({
      data: [
        {
          agentRunId: run.id,
          index: 2,
          role: AgentMessageRole.tool,
          parts: [{ type: 'tool-result' }],
        },
        {
          agentRunId: run.id,
          index: 1,
          role: AgentMessageRole.assistant,
          parts: [{ type: 'text', text: 'second' }],
        },
        {
          agentRunId: run.id,
          index: 0,
          role: AgentMessageRole.user,
          parts: [{ type: 'text', text: 'first' }],
        },
      ],
    })
    const getFile = track(vi.spyOn(service.app.get(S3Service), 'getFile'))

    const res = await service.client.get(`${path}/${run.id}`, { headers })
    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      run: { runId: run.id, status: 'COMPLETED', resumeAttempts: 2 },
      artifact: { outcome: 'wait' },
      conversationLog: 'user: first\n\nassistant: second',
    })
    expect(getFile).not.toHaveBeenCalled()
  })
})
