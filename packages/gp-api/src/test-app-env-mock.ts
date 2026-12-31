import { afterAll, afterEach, vi } from 'vitest'
import { resetAppEnvOverrides } from '@/shared/test-utils/appEnvOverrides'
import type { MockedVendor } from '@/shared/util/appEnvironment.util'

// One mock for every shared-modules test file, so a file that needs a different deploy env
// sets appEnvOverrides instead of calling vi.mock, which would move it to the
// slower fresh-modules project (see vitest.config.ts).
vi.mock('@/shared/util/appEnvironment.util', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/shared/util/appEnvironment.util')>()
  const { appEnvOverrides } =
    await import('@/shared/test-utils/appEnvOverrides.js')
  return {
    ...actual,
    get IS_NON_PROD_DEPLOY() {
      return appEnvOverrides.IS_NON_PROD_DEPLOY ?? actual.IS_NON_PROD_DEPLOY
    },
    get VENDOR_MODE() {
      return appEnvOverrides.VENDOR_MODE ?? actual.VENDOR_MODE
    },
    get VENDOR_CRONS_ENABLED() {
      return appEnvOverrides.VENDOR_CRONS_ENABLED ?? actual.VENDOR_CRONS_ENABLED
    },
    get LIVE_VENDORS() {
      return appEnvOverrides.LIVE_VENDORS ?? actual.LIVE_VENDORS
    },
    isVendorLive: (vendor: MockedVendor) =>
      (appEnvOverrides.VENDOR_MODE ?? actual.VENDOR_MODE) === 'live' ||
      (appEnvOverrides.LIVE_VENDORS ?? actual.LIVE_VENDORS).has(vendor),
    get APP_ROOT() {
      return appEnvOverrides.APP_ROOT ?? actual.APP_ROOT
    },
    get WEBAPP_ROOT() {
      return appEnvOverrides.WEBAPP_ROOT ?? actual.WEBAPP_ROOT
    },
  }
})

vi.mock(
  '@/contactInteraction/resolvedIdSetCap.const',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/contactInteraction/resolvedIdSetCap.const')
      >()
    const { appEnvOverrides } =
      await import('@/shared/test-utils/appEnvOverrides.js')
    return {
      get MAX_RESOLVED_ID_SET_SIZE() {
        return (
          appEnvOverrides.MAX_RESOLVED_ID_SET_SIZE ??
          actual.MAX_RESOLVED_ID_SET_SIZE
        )
      },
    }
  },
)

vi.mock(
  '@/peopleDb/databricks/recommendedListStatementBudget.const',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/peopleDb/databricks/recommendedListStatementBudget.const')
      >()
    const { appEnvOverrides } =
      await import('@/shared/test-utils/appEnvOverrides.js')
    return {
      get RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES() {
        return (
          appEnvOverrides.RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES ??
          actual.RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES
        )
      },
    }
  },
)

vi.mock(
  '@/emailOutreach/senderProfileTimeout.const',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/emailOutreach/senderProfileTimeout.const')
      >()
    const { appEnvOverrides } =
      await import('@/shared/test-utils/appEnvOverrides.js')
    return {
      get SENDER_PROFILE_TIMEOUT_MS() {
        return (
          appEnvOverrides.SENDER_PROFILE_TIMEOUT_MS ??
          actual.SENDER_PROFILE_TIMEOUT_MS
        )
      },
    }
  },
)

afterEach(() => {
  resetAppEnvOverrides()
})

afterAll(() => {
  resetAppEnvOverrides()
})
