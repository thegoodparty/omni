import { describe, expect, it, vi } from 'vitest'
import {
  checkSecretKeyAdditions,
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

describe('selectInventoryRun', () => {
  it('chooses the newest main release run with an inventory', () => {
    expect(selectInventoryRun(['4', '3', '1'], ['5', '1', '3'])).toBe('3')
  })

  it('does not use artifacts outside the selected main release runs', () => {
    expect(selectInventoryRun(['4', '3', '1'], ['5', '2'])).toBeUndefined()
  })
})
