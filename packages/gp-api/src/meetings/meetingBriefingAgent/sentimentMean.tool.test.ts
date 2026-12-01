import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import {
  PeopleDbxStatementClient,
  type PeopleDbxRows,
} from '@/peopleDb/databricks/peopleDbxStatement.client'
import type { ToolContext } from '@/agents/tools/tool'
import { sentimentMean } from './sentimentMean.tool'

// A `mean_score` is a figure a reader acts on, and the eval caught a run
// reporting 46 and 49 that its own decision trail admitted were "estimated"
// from threshold counts. No schema check can tell such a number from a real
// one, so the mean is not something the model types: `sentimentMean` runs one
// fixed `AVG` over the run's scope and returns it.
const service = useTestService()

const seedRun = async (orgSlug: string) =>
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

const ctxFor = (runId: string, organizationSlug: string): ToolContext => ({
  runId,
  stepKey: '0:sentimentMean:0',
  organizationSlug,
  signal: new AbortController().signal,
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  get: ((token: unknown) =>
    service.app.get(token as never)) as ToolContext['get'],
})

const stubQuery = (rows: Array<Array<string | null>>) =>
  vi
    .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
    .mockResolvedValue({
      columns: ['mean_score', 'n', 'scored'],
      rows,
    } as PeopleDbxRows)

beforeEach(async () => {
  await seedOrg(`sentiment-${Date.now()}`)
})

const seedOrg = async (slug: string) => {
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return slug
}

describe('sentimentMean', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('returns the mean the warehouse computed, with its scope', async () => {
    const orgSlug = await seedOrg(`sentiment-ok-${Date.now()}`)
    const run = await seedRun(orgSlug)
    const query = stubQuery([['54.3', '900', '812']])

    const result = await sentimentMean.execute(
      { column: 'hs_gun_control_support' },
      ctxFor(run.id, orgSlug),
    )

    expect(result).toEqual({
      ok: true,
      column: 'hs_gun_control_support',
      mean_score: 54.3,
      // The scored cohort, not COUNT(*): 900 constituents, 812 with a score.
      voter_count: 812,
      scope: 'state',
    })
    // Scope values are BOUND, never spliced: they come from caller-supplied org
    // data, where an apostrophe in a district name would otherwise break or
    // alter the statement.
    const statement = query.mock.calls[0]?.[0]
    expect(statement?.sql).toContain('Residence_Addresses_State = :state')
    expect(statement?.sql).not.toContain("'MN'")
    expect(statement?.params).toEqual([
      { name: 'state', value: 'MN', type: 'STRING' },
    ])
    // One fixed projection: an AVG of the named column, never a count-derived
    // proportion, and never SQL the model composed.
    const sql = String(query.mock.calls[0]?.[0]?.sql ?? '')
    expect(sql).toContain('AVG(CAST(`hs_gun_control_support` AS DOUBLE))')
    expect(sql).not.toContain('CASE WHEN')
  })

  it('refuses a column outside the catalog rather than querying it', async () => {
    const orgSlug = await seedOrg(`sentiment-bad-${Date.now()}`)
    const run = await seedRun(orgSlug)
    const query = stubQuery([['54.3', '900', '812']])

    const result = await sentimentMean.execute(
      { column: 'hs_made_up_column' },
      ctxFor(run.id, orgSlug),
    )

    expect(result).toMatchObject({ ok: false, reason: 'unknown_column' })
    expect(query).not.toHaveBeenCalled()
  })

  it('reports no_column when the column has no coverage here', async () => {
    // A NULL AVG is missing data, not a zero: the sentiment section must be
    // omitted rather than published as "0".
    const orgSlug = await seedOrg(`sentiment-null-${Date.now()}`)
    const run = await seedRun(orgSlug)
    stubQuery([[null, '900', '812']])

    const result = await sentimentMean.execute(
      { column: 'hs_gun_control_support' },
      ctxFor(run.id, orgSlug),
    )

    expect(result).toMatchObject({ ok: false, reason: 'no_column' })
  })

  it('suppresses a cell below the constituent floor', async () => {
    const orgSlug = await seedOrg(`sentiment-small-${Date.now()}`)
    const run = await seedRun(orgSlug)
    stubQuery([['61.0', '5000', '37']])

    const result = await sentimentMean.execute(
      { column: 'hs_gun_control_support' },
      ctxFor(run.id, orgSlug),
    )

    expect(result).toMatchObject({ ok: false, reason: 'suppressed' })
  })

  it('reports a warehouse failure as a value, so the item omits its sentiment', async () => {
    // The tool must never throw: a run whose warehouse is unreachable gets a
    // reason it can record and then omit the section. Substituting a zero or an
    // estimate here is exactly the a9 regression.
    const orgSlug = await seedOrg(`sentiment-fail-${Date.now()}`)
    const run = await seedRun(orgSlug)
    vi.spyOn(
      service.app.get(PeopleDbxStatementClient),
      'query',
    ).mockRejectedValue(new Error('warehouse unreachable'))

    const result = await sentimentMean.execute(
      { column: 'hs_gun_control_support' },
      ctxFor(run.id, orgSlug),
    )

    expect(result).toMatchObject({ ok: false, reason: 'query_failed' })
  })
})
