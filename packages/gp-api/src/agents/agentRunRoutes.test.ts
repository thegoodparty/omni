import {
  GetQueueUrlCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs'
import { HttpStatus } from '@nestjs/common'
import { mockClient } from 'aws-sdk-client-mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  OrganizationRole,
} from '@/generated/prisma'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { AgentRunRoutesService } from '@/agents/agentRunRoutes.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { TEST_CLERK_ID, useTestService } from '@/test-service'

// The judge's run routes: one door into any background agent, on whichever
// engine runs it. Every test drives them over HTTP, as the judge does.

const service = useTestService()

const sqsMock = mockClient(SQSClient)
const QUEUE_URL = 'https://sqs.us-west-2.amazonaws.com/1/agent-dispatch.fifo'

const ORG_SLUG = 'judge-run-route-org'

// A suite writes one input per case, in the shape every agent has: its
// manifest's, whose fields are snake_case. Both arms below are driven by this
// same object, which is the point of the route.
const TRENDING_INPUT = {
  organization_slug: ORG_SLUG,
  state: 'NC',
  office: 'City Council Member',
  district_descriptor: 'FAYETTEVILLE CITY WARD 2, NC',
}

const startRun = (name: string, input: Record<string, unknown>) =>
  service.client.post<{ runId: string }>(`/v1/agents/${name}/runs`, { input })

const readRun = (runId: string) =>
  service.client.get<{
    status: string
    artifact: unknown
    error: string | null
  }>(`/v1/agents/runs/${runId}`)

const seedOrg = async (ownerId = service.user.id, slug = ORG_SLUG) => {
  await service.prisma.organization.create({ data: { slug, ownerId } })
  return slug
}

beforeEach(async () => {
  sqsMock.reset()
  sqsMock.on(GetQueueUrlCommand).resolves({ QueueUrl: QUEUE_URL })
  sqsMock.on(SendMessageCommand).resolves({ MessageId: 'm-1' })
  vi.stubEnv('AGENT_DISPATCH_QUEUE_NAME', 'agent-dispatch.fifo')
  await seedOrg()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the deploy gate', () => {
  it('refuses both routes on prod, as if they were not there', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')

    expect((await startRun('trending_issues', TRENDING_INPUT)).status).toBe(
      HttpStatus.NOT_FOUND,
    )
    expect((await readRun('any-run-id')).status).toBe(HttpStatus.NOT_FOUND)
  })

  it('refuses both routes on qa', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'qa')

    expect((await startRun('trending_issues', TRENDING_INPUT)).status).toBe(
      HttpStatus.NOT_FOUND,
    )
    expect((await readRun('any-run-id')).status).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('membership', () => {
  it('refuses an org the caller does not belong to, and starts nothing', async () => {
    const other = await service.prisma.user.create({
      data: { clerkId: 'user_other', email: 'other@goodparty.org' },
    })
    await seedOrg(other.id, 'someone-elses-org')

    const res = await startRun('trending_issues', {
      ...TRENDING_INPUT,
      organization_slug: 'someone-elses-org',
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await service.prisma.experimentRun.count()).toBe(0)
  })

  it('refuses a run whose org the caller does not belong to', async () => {
    const other = await service.prisma.user.create({
      data: { clerkId: 'user_other', email: 'other@goodparty.org' },
    })
    await seedOrg(other.id, 'someone-elses-org')
    const run = await service.prisma.experimentRun.create({
      data: {
        experimentType: 'trending_issues',
        organizationSlug: 'someone-elses-org',
        status: ExperimentRunStatus.COMPLETED,
      },
    })

    expect((await readRun(run.runId)).status).toBe(HttpStatus.NOT_FOUND)
  })

  it('refuses an input that names no org', async () => {
    expect((await startRun('trending_issues', { state: 'NC' })).status).toBe(
      HttpStatus.BAD_REQUEST,
    )
  })
})

// `compliance_setup` buys a domain and submits to Peerly, so it is startable
// only where a deploy mocks both: these routes 404 on prod and qa, and dev and
// previews set VENDOR_MODE=mock. One input drives both arms, in the snake_case
// shape every agent has. It carries the compliance record id only gp-api's
// agent takes: the route projects the PMF arm down to its manifest's fields and
// adds the two params that are the dispatch's own.
const COMPLIANCE_INPUT = {
  organization_slug: ORG_SLUG,
  campaign_id: 1,
  tcr_compliance_id: 'ckkj2l38s0000xtn9xmfz8bbm',
  candidate_last_name: 'Smith',
  election_date: '2027-11-02',
}

describe('compliance_setup', () => {
  const asTestOwner = async () => {
    const user = await service.prisma.user.update({
      where: { id: service.user.id },
      data: { email: 'judge-compliance@test.goodparty.org' },
    })
    await service.prisma.campaign.create({
      data: {
        id: COMPLIANCE_INPUT.campaign_id,
        userId: user.id,
        slug: ORG_SLUG,
        organizationSlug: ORG_SLUG,
        isPro: true,
      },
    })
    return user
  }

  it('does not dispatch compliance setup for a regular user', async () => {
    const res = await startRun('compliance_setup', COMPLIANCE_INPUT)

    expect(res.status).toBe(HttpStatus.FORBIDDEN)
    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await service.prisma.experimentRun.count()).toBe(0)
  })

  it('does not dispatch for a test user who is only an organization member', async () => {
    const user = await asTestOwner()
    const otherOwner = await service.prisma.user.create({
      data: { email: 'other-owner@test.goodparty.org' },
    })
    const otherOrg = await seedOrg(otherOwner.id, 'other-judge-org')
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: otherOrg,
        userId: user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })

    const res = await startRun('compliance_setup', {
      ...COMPLIANCE_INPUT,
      organization_slug: otherOrg,
    })

    expect(res.status).toBe(HttpStatus.FORBIDDEN)
    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await service.prisma.experimentRun.count()).toBe(0)
  })

  it('does not dispatch for a campaign outside the selected organization', async () => {
    const user = await asTestOwner()
    const otherOrg = await seedOrg(user.id, 'other-judge-org')
    const res = await startRun('compliance_setup', {
      ...COMPLIANCE_INPUT,
      organization_slug: otherOrg,
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.experimentRun.count()).toBe(0)
  })

  // The PMF Engine mints the run's actor token for the Clerk id in params, so
  // the run's writes are made as the caller: never as an id the input names.
  // A judge run is also always a first dispatch.
  it('gives the PMF manifest its own fields, as its actor', async () => {
    await asTestOwner()
    const res = await startRun('compliance_setup', {
      ...COMPLIANCE_INPUT,
      clerk_user_id: 'user_someone_else',
      trigger: 'recovery_resume',
      domain_budget_cap_usd: 12,
    })
    expect(res.status).toBe(HttpStatus.CREATED)

    const run = await service.prisma.experimentRun.findUniqueOrThrow({
      where: { runId: res.data.runId },
    })
    expect(run.experimentType).toBe('compliance_setup')
    expect(run.status).toBe(ExperimentRunStatus.QUEUED)
    expect(run.params).toEqual({
      campaign_id: 1,
      candidate_last_name: 'Smith',
      election_date: '2027-11-02',
      domain_budget_cap_usd: 12,
      clerk_user_id: TEST_CLERK_ID,
      trigger: 'initial',
    })
    expect(await service.prisma.agentRun.count()).toBe(0)
  })

  it('refuses the PMF dispatch for a caller with no Clerk id', async () => {
    // Reached as the service: the session guard cannot sign in a user whose row
    // has no Clerk id, so there is no request that takes this shape.
    const user = await asTestOwner()

    await expect(
      service.app
        .get(AgentRunRoutesService)
        .start('compliance_setup', COMPLIANCE_INPUT, {
          ...user,
          clerkId: null,
        }),
    ).rejects.toThrow(/Clerk id/)
    expect(await service.prisma.experimentRun.count()).toBe(0)
  })

  it("starts gp-api's own agent from the same input", async () => {
    await asTestOwner()
    vi.stubEnv('AGENTS_ON_GP_API', 'compliance_setup')

    const res = await startRun('compliance_setup', COMPLIANCE_INPUT)

    expect(res.status).toBe(HttpStatus.CREATED)
    const run = await service.prisma.agentRun.findUniqueOrThrow({
      where: { id: res.data.runId },
    })
    expect(run.agentName).toBe('compliance_setup')
    expect(run.organizationSlug).toBe(ORG_SLUG)
    expect(run.status).toBe(AgentRunStatus.queued)
    expect(run.input).toEqual({
      organizationSlug: ORG_SLUG,
      campaignId: 1,
      tcrComplianceId: 'ckkj2l38s0000xtn9xmfz8bbm',
      candidateLastName: 'Smith',
      electionDate: '2027-11-02',
      domainBudgetCapUsd: 10,
      resumeAttempts: 0,
    })
    expect(await service.prisma.experimentRun.count()).toBe(0)
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0)
  })
})

describe('on gp-api', () => {
  beforeEach(() => {
    vi.stubEnv('AGENTS_ON_GP_API', 'trending_issues')
  })

  it('starts an AgentRun from the same snake_case input the PMF Engine takes', async () => {
    const res = await startRun('trending_issues', TRENDING_INPUT)

    expect(res.status).toBe(HttpStatus.CREATED)
    const run = await service.prisma.agentRun.findUniqueOrThrow({
      where: { id: res.data.runId },
    })
    expect(run.agentName).toBe('trending_issues')
    expect(run.organizationSlug).toBe(ORG_SLUG)
    expect(run.status).toBe(AgentRunStatus.queued)
    expect(run.input).toEqual({
      organizationSlug: ORG_SLUG,
      state: 'NC',
      office: 'City Council Member',
      districtDescriptor: 'FAYETTEVILLE CITY WARD 2, NC',
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown as string,
    })
    expect(await service.prisma.experimentRun.count()).toBe(0)
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0)
  })

  it('keeps a today the suite supplied rather than overwriting it', async () => {
    const res = await startRun('trending_issues', {
      ...TRENDING_INPUT,
      today: '2026-11-19',
    })

    const run = await service.prisma.agentRun.findUniqueOrThrow({
      where: { id: res.data.runId },
    })
    expect(run.input).toMatchObject({ today: '2026-11-19' })
  })

  it('binds a hintless top issues input from the signed-in office, not the body', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    const slug = await seedOrg(service.user.id, 'eo-judge-ward-2')
    const serve = vi
      .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
      .mockResolvedValueOnce({
        state: 'NC',
        positionName: 'City Council Member',
        l2DistrictType: 'City_Ward',
        l2DistrictName: 'FAYETTEVILLE CITY WARD 2',
        districtId: 'trusted-ward-2',
      })

    const res = await startRun('top_community_issues', {
      ...TRENDING_INPUT,
      organization_slug: slug,
      district_binding: { district_id: 'body-ward-3' },
      districtDescriptor: 'untrusted camel-case override',
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    const run = await service.prisma.agentRun.findUniqueOrThrow({
      where: { id: res.data.runId },
    })
    expect(run.agentName).toBe('top_community_issues')
    expect(run.status).toBe(AgentRunStatus.queued)
    expect(run.input).toMatchObject({
      organizationSlug: slug,
      state: 'NC',
      office: 'City Council Member',
      districtDescriptor: 'FAYETTEVILLE CITY WARD 2, NC',
      districtBinding: { districtId: 'trusted-ward-2', positionId: null },
    })
    expect(run.input).not.toHaveProperty('l2DistrictType')
    expect(run.input).not.toHaveProperty('l2DistrictName')
    serve.mockRestore()
  })

  it('only lets a test owner queue mismatched top issues research, without a district binding', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    const slug = await seedOrg(service.user.id, 'eo-judge-ward-2')
    const input = { ...TRENDING_INPUT, organization_slug: slug, state: 'TX' }
    const res = await startRun('top_community_issues', input)
    expect(res.status).toBe(HttpStatus.FORBIDDEN)

    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { email: 'judge-top-issues@test.goodparty.org' },
    })
    const judge = await startRun('top_community_issues', input)
    expect(judge.status).toBe(HttpStatus.CREATED)
    const run = await service.prisma.agentRun.findUniqueOrThrow({
      where: { id: judge.data.runId },
    })
    expect(run.input).toMatchObject({ districtBinding: null })
  })

  it('reads the artifact off the run once it has one', async () => {
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'trending_issues',
        organizationSlug: ORG_SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: ORG_SLUG },
        artifact: { list: 'trending', issues: [] },
      },
    })

    const res = await readRun(run.id)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({
      status: 'completed',
      artifact: { list: 'trending', issues: [] },
      error: null,
    })
  })

  it('reports a failed run with its error', async () => {
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'trending_issues',
        organizationSlug: ORG_SLUG,
        status: AgentRunStatus.failed,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: ORG_SLUG },
        error: 'the model ran out of steps',
      },
    })

    const res = await readRun(run.id)

    expect(res.data).toEqual({
      status: 'failed',
      artifact: null,
      error: 'the model ran out of steps',
    })
  })
})

describe('on the PMF Engine', () => {
  beforeEach(async () => {
    // Every judge run brings a new test user, and the product's own dispatch
    // guard refuses those. This route is the one caller that dispatches as one.
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { email: 'judge-abc123@test.goodparty.org' },
    })
  })

  it('dispatches the same input through the experiment path', async () => {
    const res = await startRun('trending_issues', TRENDING_INPUT)

    expect(res.status).toBe(HttpStatus.CREATED)
    const run = await service.prisma.experimentRun.findUniqueOrThrow({
      where: { runId: res.data.runId },
    })
    expect(run.experimentType).toBe('trending_issues')
    expect(run.organizationSlug).toBe(ORG_SLUG)
    expect(run.status).toBe(ExperimentRunStatus.QUEUED)
    expect(run.params).toEqual(TRENDING_INPUT)
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(1)
    expect(await service.prisma.agentRun.count()).toBe(0)
  })

  // A manifest that does not declare organization_slug declares
  // `additionalProperties: false`, so the dispatch Lambda would refuse a params
  // object carrying the org. The org travels on the envelope only.
  it('drops the org from params where the manifest does not declare it', async () => {
    const res = await startRun('meeting_schedule', {
      organization_slug: ORG_SLUG,
      state: 'MN',
      office: 'Burnsville City Council Member',
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    const run = await service.prisma.experimentRun.findUniqueOrThrow({
      where: { runId: res.data.runId },
    })
    expect(run.organizationSlug).toBe(ORG_SLUG)
    expect(run.params).toEqual({
      state: 'MN',
      office: 'Burnsville City Council Member',
    })
  })

  it('reads the artifact the run published to S3', async () => {
    const run = await service.prisma.experimentRun.create({
      data: {
        experimentType: 'trending_issues',
        organizationSlug: ORG_SLUG,
        status: ExperimentRunStatus.COMPLETED,
        artifactBucket: 'agent-results',
        artifactKey: 'trending_issues/a-run/output.json',
      },
    })
    vi.spyOn(service.app.get(S3Service), 'getFile').mockResolvedValue(
      JSON.stringify({ list: 'trending', issues: [] }),
    )

    const res = await readRun(run.runId)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({
      status: 'completed',
      artifact: { list: 'trending', issues: [] },
      error: null,
    })
  })

  it('reports a run parked awaiting a resume as failed, because nothing resumes it', async () => {
    const run = await service.prisma.experimentRun.create({
      data: {
        experimentType: 'find_existing_ordinances',
        organizationSlug: ORG_SLUG,
        status: ExperimentRunStatus.AWAITING_RESUME,
      },
    })

    // `start` is the one dispatcher that bypasses the test-user guard, and the
    // resume loop cannot carry that bypass: it re-dispatches through the same
    // guard, which refuses a judge's @test.goodparty.org org. So the row only
    // cycles the sweep until MAX_RESUME_ATTEMPTS fails it, and reporting
    // 'running' would have the judge poll for an outcome already decided.
    expect((await readRun(run.runId)).data).toEqual({
      status: 'failed',
      artifact: null,
      error: expect.stringContaining('never resumed') as unknown as string,
    })
  })

  it('reports a run with no artifact published yet as null', async () => {
    const res = await startRun('trending_issues', TRENDING_INPUT)

    expect((await readRun(res.data.runId)).data).toEqual({
      status: 'queued',
      artifact: null,
      error: null,
    })
  })
})

describe('the product dispatchers', () => {
  it('still skip a test-user org', async () => {
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { email: 'judge-abc123@test.goodparty.org' },
    })

    const dispatched = await service.app
      .get(ExperimentRunsService)
      .dispatchRun({
        type: 'find_existing_ordinances',
        organizationSlug: ORG_SLUG,
        clerkUserId: 'user_x',
        params: {
          organization_slug: ORG_SLUG,
          state: 'NC',
          office: 'City Council Member',
        },
      })

    expect(dispatched).toBeUndefined()
    expect(await service.prisma.experimentRun.count()).toBe(0)
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0)
  })
})

describe('an unknown run', () => {
  it('is a 404', async () => {
    expect((await readRun('0191f0d0-0000-7000-8000-000000000000')).status).toBe(
      HttpStatus.NOT_FOUND,
    )
  })
})
