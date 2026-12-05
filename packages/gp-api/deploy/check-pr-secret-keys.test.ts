import { describe, expect, it, vi } from 'vitest'
import {
  checkSecretKeyAdditions,
  evaluateSecretKeyAdditions,
  listMainReleaseRuns,
  listRunsWithInventory,
  selectInventoryRun,
} from './check-pr-secret-keys'

const base = { dev: ['EXISTING'], prod: ['EXISTING', 'PROD_ONLY'] }

describe('checkSecretKeyAdditions', () => {
  it('does not load inventories for unchanged or removed declarations', () => {
    const load = vi.fn()
    expect(
      checkSecretKeyAdditions(base, { ...base, prod: ['EXISTING'] }, load),
    ).toEqual([])
    expect(load).not.toHaveBeenCalled()
  })

  it('passes an addition observed in the target environment', () => {
    const load = vi.fn(() => ['VENDOR_KEY', 'UNDECLARED_EXTRA'])
    expect(
      checkSecretKeyAdditions(
        base,
        { ...base, dev: [...base.dev, 'VENDOR_KEY'] },
        load,
      ),
    ).toEqual([])
    expect(load.mock.calls).toEqual([['dev']])
  })

  it('blocks dev-only keys that were absent from the dev secret', () => {
    const errors = checkSecretKeyAdditions(
      base,
      { ...base, dev: [...base.dev, 'S2W_API_KEY_ID', 'S2W_API_KEY_SECRET'] },
      () => ['EXISTING', 'S2W_API_KEY_ID'],
    )
    expect(errors).toEqual([
      expect.stringContaining('GP_API_DEV lacks: S2W_API_KEY_SECRET.'),
    ])
  })

  it('checks both environments for a shared addition', () => {
    const errors = checkSecretKeyAdditions(
      base,
      { dev: [...base.dev, 'SHARED_KEY'], prod: [...base.prod, 'SHARED_KEY'] },
      (env) => (env === 'dev' ? ['SHARED_KEY'] : ['PROD_ONLY']),
    )
    expect(errors).toEqual([
      expect.stringContaining('GP_API_PROD lacks: SHARED_KEY.'),
    ])
  })

  it('blocks additions when no inventory is available', () => {
    const errors = checkSecretKeyAdditions(
      base,
      { ...base, prod: [...base.prod, 'NEW_KEY'] },
      () => undefined,
    )
    expect(errors).toEqual([
      'No main release key inventory for GP_API_PROD. ' +
        'Wait for a release to observe these keys: NEW_KEY.',
    ])
  })
})

const runsReply = (runs: { id: number; run_number: number }[]) =>
  JSON.stringify({ workflow_runs: runs })

const artifactsReply = (pages: { id: number; expired: boolean }[][]) =>
  JSON.stringify(
    pages.map((page) => ({
      artifacts: page.map((artifact) => ({
        expired: artifact.expired,
        workflow_run: { id: artifact.id },
      })),
    })),
  )

const isArtifactsQuery = (args: string[]) =>
  args.some((arg) => arg.includes('/actions/artifacts'))

describe('listMainReleaseRuns', () => {
  it('orders runs newest first however the API returns them', () => {
    const gh = vi.fn(() =>
      runsReply([
        { id: 11, run_number: 3 },
        { id: 13, run_number: 5 },
        { id: 12, run_number: 4 },
      ]),
    )
    expect(listMainReleaseRuns(gh, 'owner/repo')).toEqual(['13', '12', '11'])
    expect(gh).toHaveBeenCalledWith(
      'api',
      'repos/owner/repo/actions/workflows/release.yml/runs' +
        '?branch=main&event=push&per_page=100',
    )
  })
})

describe('listRunsWithInventory', () => {
  it('reads every page and ignores an expired artifact', () => {
    const gh = vi.fn(() =>
      artifactsReply([
        [{ id: 7, expired: true }],
        [
          { id: 8, expired: false },
          { id: 9, expired: true },
        ],
      ]),
    )
    expect(listRunsWithInventory(gh, 'owner/repo', 'dev')).toEqual(['8'])
  })

  it('treats an empty listing as no inventory', () => {
    expect(listRunsWithInventory(() => '', 'owner/repo', 'prod')).toEqual([])
  })
})

describe('evaluateSecretKeyAdditions', () => {
  const source = (
    replies: { runs: string; artifacts: string },
    download: (runId: string, name: string) => string[] | undefined,
  ) => ({
    repo: 'owner/repo',
    gh: vi.fn((...args: string[]) =>
      isArtifactsQuery(args) ? replies.artifacts : replies.runs,
    ),
    download,
  })

  it('trusts the newest release that published an inventory', () => {
    const download = vi.fn(() => ['EXISTING', 'VENDOR_KEY'])
    expect(
      evaluateSecretKeyAdditions(
        base,
        { ...base, dev: [...base.dev, 'VENDOR_KEY'] },
        source(
          {
            runs: runsReply([
              { id: 900, run_number: 4 },
              { id: 901, run_number: 5 },
            ]),
            artifacts: artifactsReply([[{ id: 900, expired: false }]]),
          },
          download,
        ),
      ),
    ).toEqual([])
    expect(download.mock.calls).toEqual([
      ['900', 'gp-api-secret-key-names-dev'],
    ])
  })

  it('blocks an addition when every inventory has expired', () => {
    const download = vi.fn()
    expect(
      evaluateSecretKeyAdditions(
        base,
        { ...base, dev: [...base.dev, 'VENDOR_KEY'] },
        source(
          {
            runs: runsReply([{ id: 900, run_number: 4 }]),
            artifacts: artifactsReply([[{ id: 900, expired: true }]]),
          },
          download,
        ),
      ),
    ).toEqual([
      'No main release key inventory for GP_API_DEV. ' +
        'Wait for a release to observe these keys: VENDOR_KEY.',
    ])
    expect(download).not.toHaveBeenCalled()
  })

  it('does not query the release train for unchanged declarations', () => {
    const gh = vi.fn()
    expect(
      evaluateSecretKeyAdditions(base, base, {
        repo: 'owner/repo',
        gh,
        download: vi.fn(),
      }),
    ).toEqual([])
    expect(gh).not.toHaveBeenCalled()
  })
})

describe('selectInventoryRun', () => {
  it('chooses the newest main release run with an inventory', () => {
    expect(selectInventoryRun(['4', '3', '1'], ['5', '1', '3'])).toBe('3')
  })

  it('does not use artifacts outside the selected main release runs', () => {
    expect(selectInventoryRun(['4', '3', '1'], ['5', '2'])).toBeUndefined()
  })
})
