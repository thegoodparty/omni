import { describe, expect, it, vi } from 'vitest'
import {
  createSeatFieldSync,
  formatReport,
  findExistingOfficeHolderIds,
  parseArgs,
  requireOfficeHolderSyncConfig,
  resolveDatabaseUrl,
  runBackfill,
  syncSkipReason,
  type BackfillDeps,
  type CandidateOffice,
  type OfficeHolderBatchReadResult,
} from './backfillOfficeHolders.cli'

const OBJECT_TYPE_ID = '2-65502604'

const SYNC_ENV = {
  HUBSPOT_TOKEN: 'pat-test',
  HUBSPOT_OFFICE_HOLDER_SYNC_ENABLED: 'true',
  HUBSPOT_OFFICE_HOLDER_OBJECT_TYPE_ID: OBJECT_TYPE_ID,
  HUBSPOT_OFFICE_HOLDER_CONTACT_ASSOCIATION_TYPE_ID: '76',
  HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID: '73',
}

const makeOffice = (
  overrides: Partial<CandidateOffice> = {},
): CandidateOffice => ({
  id: 'eo-1',
  userEmail: 'holder@example.com',
  testModeCreatedAt: null,
  winSource: null,
  onboardingCompletedAt: new Date('2026-05-01T00:00:00.000Z'),
  ...overrides,
})

/**
 * A reader that answers as HubSpot does on an `idProperty` batch read: the
 * records it found in `results`, and an `OBJECT_NOT_FOUND` for each id it did
 * not. A missing record is the normal answer here, so every test goes through
 * this shape.
 */
const readerFor =
  (existingIds: string[]) =>
  async (
    _objectTypeId: string,
    body: { inputs: { id: string }[] },
  ): Promise<OfficeHolderBatchReadResult> => ({
    results: existingIds.map((id) => ({
      properties: { gp_api_elected_office_id: id },
    })),
    errors: body.inputs
      .filter(({ id }) => !existingIds.includes(id))
      .map(({ id }) => ({
        category: 'OBJECT_NOT_FOUND',
        message: `No record with id ${id}`,
      })),
  })

const depsFor = (candidates: CandidateOffice[], existingIds: string[]) => {
  const sync = vi.fn().mockResolvedValue(undefined)
  const deps: BackfillDeps = {
    existingOfficeHolderIds: (ids) =>
      findExistingOfficeHolderIds(readerFor(existingIds), OBJECT_TYPE_ID, ids),
    candidates: async (ids) =>
      ids ? candidates.filter(({ id }) => ids.includes(id)) : candidates,
    sync,
  }
  return { deps, sync }
}

describe('requireOfficeHolderSyncConfig', () => {
  it('refuses when the sync flag is off', () => {
    vi.stubEnv('HUBSPOT_TOKEN', SYNC_ENV.HUBSPOT_TOKEN)
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_SYNC_ENABLED', '')
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_OBJECT_TYPE_ID', OBJECT_TYPE_ID)
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_CONTACT_ASSOCIATION_TYPE_ID', '76')
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID', '73')

    expect(() => requireOfficeHolderSyncConfig()).toThrow(
      /not configured in this environment/,
    )

    vi.unstubAllEnvs()
  })

  it('refuses when an association type id is not set', () => {
    vi.stubEnv('HUBSPOT_TOKEN', SYNC_ENV.HUBSPOT_TOKEN)
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_SYNC_ENABLED', 'true')
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_OBJECT_TYPE_ID', OBJECT_TYPE_ID)
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_CONTACT_ASSOCIATION_TYPE_ID', '76')
    vi.stubEnv('HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID', '')

    expect(() => requireOfficeHolderSyncConfig()).toThrow(
      /HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID/,
    )

    vi.unstubAllEnvs()
  })

  it('returns the config when everything is set', () => {
    expect(requireOfficeHolderSyncConfig(SYNC_ENV)).toEqual({
      objectTypeId: OBJECT_TYPE_ID,
      contactAssociationTypeId: 76,
      companyAssociationTypeId: 73,
    })
  })
})

describe('resolveDatabaseUrl', () => {
  it('keeps an explicit DATABASE_URL', () => {
    expect(
      resolveDatabaseUrl({
        DATABASE_URL: 'postgresql://u:p@db:5432/gpdb',
        DB_USER: 'ignored',
      }),
    ).toBe('postgresql://u:p@db:5432/gpdb')
  })

  it('builds it from the parts the deployed task carries', () => {
    expect(
      resolveDatabaseUrl({
        DB_USER: 'gpuser',
        DB_PASSWORD: 'p@ss word',
        DB_HOST: 'gp-api-prod.cluster-abc.us-west-2.rds.amazonaws.com',
        DB_NAME: 'gpdb',
      }),
    ).toBe(
      'postgresql://gpuser:p%40ss%20word@' +
        'gp-api-prod.cluster-abc.us-west-2.rds.amazonaws.com:5432/gpdb',
    )
  })

  it('refuses when there is nothing to connect to', () => {
    expect(() => resolveDatabaseUrl({})).toThrow(/there is no database/)
  })
})

describe('parseArgs', () => {
  it('defaults to a dry run over every candidate', () => {
    expect(parseArgs([])).toEqual({ apply: false, ids: null, limit: null })
  })

  it('reads --apply, --limit and --ids', () => {
    expect(
      parseArgs(['--apply', '--limit', '5', '--ids', 'eo-1, eo-2']),
    ).toEqual({ apply: true, ids: ['eo-1', 'eo-2'], limit: 5 })
  })

  it('refuses a non-integer --limit', () => {
    expect(() => parseArgs(['--limit', 'five'])).toThrow(/positive integer/)
  })

  it('refuses an unknown option', () => {
    expect(() => parseArgs(['--go'])).toThrow(/Unrecognized option/)
  })
})

describe('findExistingOfficeHolderIds', () => {
  it('reads by the office id property, 100 ids per call', async () => {
    const read = vi.fn<Parameters<typeof findExistingOfficeHolderIds>[0]>(
      async () => ({ results: [] }),
    )
    const ids = Array.from({ length: 250 }, (_, index) => `eo-${index}`)

    await findExistingOfficeHolderIds(read, OBJECT_TYPE_ID, ids)

    expect(read).toHaveBeenCalledTimes(3)
    expect(read.mock.calls[0]?.[0]).toBe(OBJECT_TYPE_ID)
    expect(read.mock.calls[0]?.[1]).toMatchObject({
      idProperty: 'gp_api_elected_office_id',
      properties: ['gp_api_elected_office_id'],
    })
    expect(read.mock.calls[0]?.[1].inputs).toHaveLength(100)
    expect(read.mock.calls[2]?.[1].inputs).toHaveLength(50)
  })

  it('returns the ids HubSpot reports, and only those it asked about', async () => {
    const read = async (): Promise<OfficeHolderBatchReadResult> => ({
      results: [
        { properties: { gp_api_elected_office_id: 'eo-1' } },
        { properties: { gp_api_elected_office_id: 'eo-someone-else' } },
        { properties: { gp_api_elected_office_id: null } },
      ],
    })

    const existing = await findExistingOfficeHolderIds(read, OBJECT_TYPE_ID, [
      'eo-1',
      'eo-2',
    ])

    expect([...existing]).toEqual(['eo-1'])
  })

  it('makes no HubSpot call when there is nothing to look up', async () => {
    const read = vi.fn<Parameters<typeof findExistingOfficeHolderIds>[0]>(
      async () => ({ results: [] }),
    )

    const existing = await findExistingOfficeHolderIds(read, OBJECT_TYPE_ID, [])

    expect(read).not.toHaveBeenCalled()
    expect(existing.size).toBe(0)
  })

  it('reads a not-found error as no record, not as a failure', async () => {
    const read = async (): Promise<OfficeHolderBatchReadResult> => ({
      results: [{ properties: { gp_api_elected_office_id: 'eo-1' } }],
      errors: [
        { category: 'OBJECT_NOT_FOUND', message: 'No record with id eo-2' },
      ],
    })

    const existing = await findExistingOfficeHolderIds(read, OBJECT_TYPE_ID, [
      'eo-1',
      'eo-2',
    ])

    expect([...existing]).toEqual(['eo-1'])
  })

  it('reads a 404 for a batch of nothing but missing ids as no records', async () => {
    const read = async (): Promise<OfficeHolderBatchReadResult> => {
      throw Object.assign(new Error('HTTP-Code: 404'), {
        code: 404,
        body: { status: 'error', category: 'OBJECT_NOT_FOUND' },
      })
    }

    const existing = await findExistingOfficeHolderIds(read, OBJECT_TYPE_ID, [
      'eo-1',
      'eo-2',
    ])

    expect(existing.size).toBe(0)
  })

  it('refuses rather than reading an errored batch as "no records"', async () => {
    const read = async (): Promise<OfficeHolderBatchReadResult> => ({
      results: [],
      errors: [
        {
          category: 'INVALID_PROPERTY_VALUE',
          message: 'INVALID_PROPERTY_VALUE',
        },
      ],
    })

    await expect(
      findExistingOfficeHolderIds(read, OBJECT_TYPE_ID, ['eo-1']),
    ).rejects.toThrow(/INVALID_PROPERTY_VALUE/)
  })

  it('refuses a 404 that is not a missing record', async () => {
    const read = async (): Promise<OfficeHolderBatchReadResult> => {
      throw Object.assign(new Error('HTTP-Code: 404'), {
        code: 404,
        body: { status: 'error', category: 'INVALID_OBJECT_TYPE' },
      })
    }

    await expect(
      findExistingOfficeHolderIds(read, OBJECT_TYPE_ID, ['eo-1']),
    ).rejects.toThrow(/404/)
  })
})

describe('syncSkipReason', () => {
  it('names a prepared office', () => {
    expect(
      syncSkipReason(
        makeOffice({ winSource: 'pending', onboardingCompletedAt: null }),
      ),
    ).toBe('prepared office')
  })

  it('names a test user and a test-mode organization', () => {
    expect(
      syncSkipReason(makeOffice({ userEmail: 'someone@test.goodparty.org' })),
    ).toBe('test user')
    expect(syncSkipReason(makeOffice({ testModeCreatedAt: new Date() }))).toBe(
      'test-mode organization',
    )
  })

  it('names nothing for an onboarded office with a real user', () => {
    expect(syncSkipReason(makeOffice())).toBeNull()
  })
})

describe('runBackfill', () => {
  it('writes nothing on a dry run', async () => {
    const { deps, sync } = depsFor(
      [makeOffice(), makeOffice({ id: 'eo-2' })],
      [],
    )

    const report = await runBackfill(deps, parseArgs(['--ids', 'eo-1,eo-2']))

    expect(sync).not.toHaveBeenCalled()
    expect(report.toCreate).toEqual(['eo-1', 'eo-2'])
    expect(report.attempted).toEqual([])
    expect(report.created).toEqual([])
  })

  it('skips an office that already has a record and never syncs it', async () => {
    const { deps, sync } = depsFor(
      [makeOffice(), makeOffice({ id: 'eo-2' })],
      ['eo-1'],
    )

    const report = await runBackfill(deps, parseArgs(['--apply']))

    expect(report.alreadyHasRecord).toEqual(['eo-1'])
    expect(report.toCreate).toEqual(['eo-2'])
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith('eo-2')
  })

  it('syncs a missing office with the seat fields', async () => {
    const syncElectedOffice = vi
      .fn<(id: string, options: { sendSeatFields: boolean }) => Promise<void>>()
      .mockResolvedValue(undefined)
    const { deps } = depsFor([makeOffice()], [])

    // The CLI hands the service through this adapter, so asserting here is
    // asserting the call the run makes.
    const sync = createSeatFieldSync({ syncElectedOffice })
    await runBackfill({ ...deps, sync }, parseArgs(['--apply']))

    expect(syncElectedOffice).toHaveBeenCalledWith('eo-1', {
      sendSeatFields: true,
    })
  })

  it('caps the creates at --limit and leaves the rest for a later run', async () => {
    const offices = ['eo-1', 'eo-2', 'eo-3'].map((id) => makeOffice({ id }))
    const { deps, sync } = depsFor(offices, [])

    const report = await runBackfill(
      deps,
      parseArgs(['--apply', '--limit', '2']),
    )

    expect(sync).toHaveBeenCalledTimes(2)
    expect(report.attempted).toEqual(['eo-1', 'eo-2'])
    expect(report.cappedByLimit).toEqual(['eo-3'])
  })

  it('spends a small --limit on the offices the sync would create', async () => {
    const offices = [
      makeOffice({
        id: 'eo-1',
        winSource: 'pending',
        onboardingCompletedAt: null,
      }),
      makeOffice({ id: 'eo-2' }),
    ]
    const { deps, sync } = depsFor(offices, [])

    const report = await runBackfill(
      deps,
      parseArgs(['--apply', '--limit', '1']),
    )

    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith('eo-2')
    expect(report.cappedByLimit).toEqual(['eo-1'])
    expect(report.wouldSkip).toEqual([
      { officeId: 'eo-1', reason: 'prepared office' },
    ])
  })

  it('reports an id that is still missing after the sync', async () => {
    // HubSpot answers the read before the sync and nothing after it, which is
    // what a failed upsert inside syncElectedOffice looks like: it logs and
    // returns, so only the read back can see the office is still missing.
    const { deps } = depsFor([makeOffice()], [])

    const report = await runBackfill(deps, parseArgs(['--apply']))

    expect(report.created).toEqual([])
    expect(report.stillMissing).toEqual(['eo-1'])
    expect(report.unexplained).toEqual(['eo-1'])
  })

  it('attributes a still-missing office to the rule that skipped it', async () => {
    const { deps, sync } = depsFor(
      [makeOffice({ userEmail: 'someone@test.goodparty.org' })],
      [],
    )

    const report = await runBackfill(deps, parseArgs(['--apply']))

    expect(sync).toHaveBeenCalledWith('eo-1')
    expect(report.skippedBySync).toEqual([
      { officeId: 'eo-1', reason: 'test user' },
    ])
    expect(report.unexplained).toEqual([])
  })

  it('still prints the report when the read back fails', async () => {
    // The writes are committed by the time the verify read runs, so a HubSpot
    // failure there must not cost the operator the record of what ran.
    let reads = 0
    const deps: BackfillDeps = {
      existingOfficeHolderIds: async () => {
        if (reads++ === 0) return new Set<string>()
        throw new Error('HTTP-Code: 503')
      },
      candidates: async () => [makeOffice()],
      sync: async () => undefined,
    }

    const report = await runBackfill(deps, parseArgs(['--apply']))

    expect(report.attempted).toEqual(['eo-1'])
    expect(report.unverified).toBe(true)
    expect(report.created).toEqual([])
    expect(report.failures).toEqual([
      { officeId: '(verify read)', error: 'HTTP-Code: 503' },
    ])
    expect(formatReport(report, true).join('\n')).toContain('created: unknown')
  })

  it('reports an office as created when the read back finds it', async () => {
    let reads = 0
    const deps: BackfillDeps = {
      // The first read is the existence check and must miss it; the second is
      // the verify step, which finds the record the sync just created.
      existingOfficeHolderIds: async () =>
        reads++ === 0 ? new Set<string>() : new Set(['eo-1']),
      candidates: async () => [makeOffice()],
      sync: async () => undefined,
    }

    const report = await runBackfill(deps, parseArgs(['--apply']))

    expect(report.toCreate).toEqual(['eo-1'])
    expect(report.created).toEqual(['eo-1'])
    expect(report.stillMissing).toEqual([])
  })

  it('reports an --ids entry that is not an elected office with a user', async () => {
    const { deps, sync } = depsFor([makeOffice({ id: 'eo-nope' })], [])

    const report = await runBackfill(
      deps,
      parseArgs(['--ids', 'eo-1', '--apply']),
    )

    expect(report.matchedRequestedIds).toEqual([])
    expect(report.unmatchedRequestedIds).toEqual(['eo-1'])
    expect(sync).not.toHaveBeenCalled()
  })
})

describe('formatReport', () => {
  it('prints the counts, the first ten ids, and says nothing was written', async () => {
    const offices = Array.from({ length: 12 }, (_, index) =>
      makeOffice({ id: `eo-${index}` }),
    )
    const { deps } = depsFor(offices, [])

    const lines = formatReport(
      await runBackfill(deps, parseArgs([])),
      false,
    ).join('\n')

    expect(lines).toContain('DRY RUN')
    expect(lines).toContain('candidates: 12')
    expect(lines).toContain('would create: 12')
    expect(lines).toContain('eo-9')
    expect(lines).not.toContain('eo-10')
    expect(lines).toContain('... and 2 more')
    expect(lines).toContain('Nothing was written')
  })

  it('lists the ids still missing after an apply', async () => {
    const { deps } = depsFor([makeOffice()], [])

    const lines = formatReport(
      await runBackfill(deps, parseArgs(['--apply'])),
      true,
    ).join('\n')

    expect(lines).toContain('APPLY')
    expect(lines).toContain('still missing with no rule to explain it (1)')
    expect(lines).toContain('eo-1')
  })
})
