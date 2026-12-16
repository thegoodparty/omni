import { randomUUID } from 'crypto'
import { HttpStatus } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentRunStatus, OrganizationRole } from '@/generated/prisma'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { useTestService } from '@/test-service'

// The judge's run routes: one door into any background agent. Every test drives
// them over HTTP, as the judge does.

const service = useTestService()

const ORG_SLUG = 'judge-run-route-org'

// A suite writes one input per case, in the shape every agent has: its
// manifest's, whose fields are snake_case.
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
  })

  it('refuses a run whose org the caller does not belong to', async () => {
    const other = await service.prisma.user.create({
      data: { clerkId: 'user_other', email: 'other@goodparty.org' },
    })
    await seedOrg(other.id, 'someone-elses-org')
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'trending_issues',
        organizationSlug: 'someone-elses-org',
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: 'someone-elses-org' },
      },
    })

    expect((await readRun(run.id)).status).toBe(HttpStatus.NOT_FOUND)
  })

  // These routes carry no @UseOrganization() chain, so `requireMembership` is
  // their only role line. A civic panel member holds no org membership at all,
  // so it opens no agent and no run artifact, on any deployment.
  it('refuses a civic panel member, and starts nothing', async () => {
    const other = await service.prisma.user.create({
      data: { clerkId: 'user_resident_owner', email: 'resident-owner@x.org' },
    })
    const slug = await seedOrg(other.id, 'resident-panel-org')
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: service.user.id },
    })

    const res = await startRun('trending_issues', {
      ...TRENDING_INPUT,
      organization_slug: slug,
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.agentRun.count()).toBe(0)
  })

  it('refuses to read a run in an org whose civic panel the caller sits on', async () => {
    const other = await service.prisma.user.create({
      data: { clerkId: 'user_resident_owner', email: 'resident-owner@x.org' },
    })
    const slug = await seedOrg(other.id, 'resident-panel-org')
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: service.user.id },
    })
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'trending_issues',
        organizationSlug: slug,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'a-shape',
        input: { organizationSlug: slug },
        artifact: { list: 'trending', issues: [] },
      },
    })

    expect((await readRun(run.id)).status).toBe(HttpStatus.NOT_FOUND)
  })

  it('refuses an input that names no org', async () => {
    expect((await startRun('trending_issues', { state: 'NC' })).status).toBe(
      HttpStatus.BAD_REQUEST,
    )
  })
})

// `compliance_setup` buys a domain and submits to Peerly, so it is startable
// only where a deploy mocks both: these routes 404 on prod and qa, and dev and
// previews set VENDOR_MODE=mock. The input is the snake_case shape every agent
// has, and the route converts it to the agent's camelCase fields.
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
  })

  it('does not dispatch for a test user who is only an organization member', async () => {
    const user = await asTestOwner()
    const otherOwner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'other-owner@test.goodparty.org',
      },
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
  })

  it('does not dispatch for a campaign outside the selected organization', async () => {
    const user = await asTestOwner()
    const otherOrg = await seedOrg(user.id, 'other-judge-org')
    const res = await startRun('compliance_setup', {
      ...COMPLIANCE_INPUT,
      organization_slug: otherOrg,
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.agentRun.count()).toBe(0)
  })

  it('starts the agent from the suite input', async () => {
    await asTestOwner()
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
  })
})

describe('starting a run', () => {
  it('starts an AgentRun from the snake_case input a suite writes', async () => {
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

describe('an unknown run', () => {
  it('is a 404', async () => {
    expect((await readRun('0191f0d0-0000-7000-8000-000000000000')).status).toBe(
      HttpStatus.NOT_FOUND,
    )
  })
})
