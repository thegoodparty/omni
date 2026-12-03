import { describe, expect, it, vi } from 'vitest'
import { agentManifest, manifestShapeHash } from '@/agents/manifest'
import { raceOpponentActionsAgent } from './race_opponent_actions.agent'

describe('race opponent actions people tools', () => {
  it('does not use old warehouse turns when resuming', () => {
    const definition = raceOpponentActionsAgent
    const before = agentManifest({
      input: definition.input,
      output: definition.output,
    })
    const after = agentManifest(definition)
    expect(manifestShapeHash(after)).not.toBe(manifestShapeHash(before))
    expect(definition.tools).not.toHaveProperty('queryDatabricks')
  })

  it('does not treat a partial threshold pair as usable race evidence', async () => {
    const issueSignals = vi.fn().mockResolvedValue({
      ok: true,
      total: 100,
      topics: [{ topic: 'example', atLeast50: null, atLeast70: null }],
    })
    const ctx = {
      runId: 'example-run',
      stepKey: 'example-step',
      organizationSlug: 'win',
      signal: AbortSignal.timeout(1000),
      get: (() => ({ issueSignals, scope: async () => ({}) })) as never,
    }
    await expect(
      raceOpponentActionsAgent.tools.get_district_issue_signals?.execute(
        {},
        ctx,
      ),
    ).resolves.toEqual({ ok: false, reason: 'no_coverage' })
  })

  it('binds the read to the trusted run organization and separates metadata', async () => {
    const scope = vi.fn().mockResolvedValue(null)
    const describe = vi.fn().mockResolvedValue({ columns: [] })
    const query = vi.fn().mockResolvedValue({ ok: false })
    const ctx = {
      runId: 'example-run',
      stepKey: 'example-step',
      organizationSlug: 'trusted-win-org',
      signal: AbortSignal.timeout(1000),
      get: (() => ({ scope, describe, query })) as never,
    }
    const {
      query_people_data,
      describe_people_data,
      get_district_issue_signals,
    } = raceOpponentActionsAgent.tools
    expect(query_people_data?.readsWarehouse).toBeUndefined()
    expect(describe_people_data?.readsWarehouse).toBeUndefined()
    expect(get_district_issue_signals?.readsWarehouse).toBe(true)
    await describe_people_data?.execute({}, ctx)
    const sql = 'SELECT FirstName FROM people_data LIMIT 1'
    await query_people_data?.execute({ sql }, ctx)
    expect(scope).toHaveBeenCalledWith(ctx.organizationSlug, 'win')
    expect(describe).toHaveBeenCalledWith(null, ctx.signal)
    expect(query).toHaveBeenCalledWith(null, sql, ctx.signal)
  })
})
