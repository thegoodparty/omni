import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { PeopleDatasetService } from '@/peopleDb/services/peopleDataset.service'
import type { ToolContext } from '@/agents/tools/tool'
import {
  meetingBriefingAgent,
  meetingBriefingDatabricksScope,
  meetingBriefingDatabricksTables,
} from './meetingBriefing.agent'

// The grant this agent's warehouse tool declares.
//
// The eval on `0895a0b1a5` came back WORSE with error placeholders on a1, a4
// and a8 — packets that were found and read, then abandoned because every
// warehouse query was refused with INSUFFICIENT_PERMISSIONS, which in turn made
// `submitOutput` refuse for want of a successful read. The agent had been
// declaring `goodparty_data_catalog.dbt.int__l2_nationwide_uniform_w_haystaq`,
// a table gp-api's Databricks principal cannot read: the mart carries a
// schema-scoped SELECT that survives a dbt rebuild, table-level grants on the
// `dbt` objects do not (peopleDbx.config.ts).
//
// This is the regression for that, asserted without a warehouse call so it
// cannot fail for a network reason of its own.
const service = useTestService()

const ctxFor = (organizationSlug: string): ToolContext => ({
  runId: 'run-1',
  stepKey: '0:queryDatabricks:0',
  organizationSlug,
  signal: new AbortController().signal,
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  get: ((token: unknown) =>
    service.app.get(token as never)) as ToolContext['get'],
})

const seedOrg = async (orgSlug: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  return orgSlug
}

// A run with the state in its input, which is where the scope comes from. The
// catalogue checks run before the table allowlist, so a query test needs this.
const seedRunFor = async (orgSlug: string) =>
  service.prisma.agentRun.create({
    data: {
      agentName: 'meeting_briefing',
      organizationSlug: orgSlug,
      status: 'running',
      manifest: {},
      shapeHash: 'hash',
      input: {
        organizationSlug: orgSlug,
        officialName: 'Rowan Ledbetter',
        state: 'MN',
        meetingDate: '2026-07-15',
      },
    },
  })

const queryDatabricksOf = () => {
  const tool = meetingBriefingAgent.tools['queryDatabricks']
  if (!tool) throw new Error('the briefing agent registers no warehouse tool')
  return tool
}

describe('the briefing warehouse table', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('declares the consumer mart, which is what the principal is granted', async () => {
    const orgSlug = await seedOrg(`agenda-table-${Date.now()}`)

    const tables = await meetingBriefingDatabricksTables(ctxFor(orgSlug))

    expect(tables).toHaveLength(1)
    // The schema the grant lives in. A `dbt.` reference here is the bug: it is
    // exactly what produced the permission failures.
    expect(tables[0]).toMatch(/^goodparty_data_catalog\.mart_gp_api\./)
    expect(tables[0]).not.toContain('.dbt.')
    expect(tables[0]).not.toContain('int__l2')
  })

  it('follows the organization between the voters and constituents marts', async () => {
    // A Serve org on consumer data reads a different mart. A table fixed at
    // definition time would be the wrong one for it even once the grant is
    // right, so the choice comes from PeopleDatasetService.
    const orgSlug = await seedOrg(`agenda-dataset-${Date.now()}`)
    const resolve = vi.spyOn(service.app.get(PeopleDatasetService), 'resolve')

    resolve.mockResolvedValue({ base: 'voters' } as never)
    expect(await meetingBriefingDatabricksTables(ctxFor(orgSlug))).toEqual([
      'goodparty_data_catalog.mart_gp_api.gp_api_voters',
    ])

    resolve.mockResolvedValue({ base: 'constituents' } as never)
    expect(await meetingBriefingDatabricksTables(ctxFor(orgSlug))).toEqual([
      'goodparty_data_catalog.mart_gp_api.gp_api_constituents',
    ])
  })

  it('rejects a query naming the dbt table the principal cannot read', async () => {
    // The declaration the agent actually registers, checked through the tool
    // rather than through the resolver: `databricksTool` refuses a query
    // naming anything outside its allowlist, before any warehouse call, so this
    // is deterministic and silent. Registering the `dbt` table would let this
    // query through — which is precisely what the eval showed happening.
    const orgSlug = await seedOrg(`agenda-dbt-refused-${Date.now()}`)
    const run = await seedRunFor(orgSlug)

    const result = await queryDatabricksOf().execute(
      {
        sql:
          'SELECT COUNT(*) AS n FROM goodparty_data_catalog.dbt.int__l2_nationwide_uniform_w_haystaq ' +
          "WHERE Residence_Addresses_State = 'MN' AND Voters_Active = 'A'",
      },
      { ...ctxFor(orgSlug), runId: run.id },
    )

    expect(result).toMatchObject({ ok: false, reason: 'rejected' })
    expect(JSON.stringify(result)).toContain('not an allowed table')
  })

  it('accepts a query naming the mart, so the grant is the one that is used', async () => {
    // The other half: the same shape against the mart passes table validation
    // (it may then fail at the warehouse, which is not this test's concern —
    // what matters is that it is not refused as a disallowed table).
    const orgSlug = await seedOrg(`agenda-mart-allowed-${Date.now()}`)
    const run = await seedRunFor(orgSlug)

    const result = await queryDatabricksOf().execute(
      {
        sql:
          'SELECT COUNT(*) AS n FROM goodparty_data_catalog.mart_gp_api.gp_api_voters ' +
          "WHERE Residence_Addresses_State = 'MN' AND Voters_Active = 'A'",
      },
      { ...ctxFor(orgSlug), runId: run.id },
    )

    expect(JSON.stringify(result)).not.toContain('not an allowed table')
  })

  it('refuses every query for an organization that no longer resolves', async () => {
    // Fail closed: no tables means the tool refuses every query rather than
    // falling back to something unscoped.
    expect(
      await meetingBriefingDatabricksTables(ctxFor('withdrawn-org')),
    ).toEqual([])
  })
})

describe('the briefing scope still comes from the run', () => {
  it('reads the state off the run input rather than anything the model sends', async () => {
    const orgSlug = await seedOrg(`agenda-scope-${Date.now()}`)
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: orgSlug,
        status: 'running',
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: '2026-07-15',
        },
      },
    })

    const scope = await meetingBriefingDatabricksScope({
      ...ctxFor(orgSlug),
      runId: run.id,
    })

    expect(scope).toEqual({ state: 'MN', district: null })
  })

  it('refuses a scope for a run belonging to another organization', async () => {
    const mine = await seedOrg(`agenda-scope-mine-${Date.now()}`)
    const theirs = await seedOrg(`agenda-scope-theirs-${Date.now()}`)
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: theirs,
        status: 'running',
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: theirs,
          officialName: 'Somebody Else',
          state: 'MN',
          meetingDate: '2026-07-15',
        },
      },
    })

    const scope = await meetingBriefingDatabricksScope({
      ...ctxFor(mine),
      runId: run.id,
    })

    expect(scope).toBeNull()
  })
})
