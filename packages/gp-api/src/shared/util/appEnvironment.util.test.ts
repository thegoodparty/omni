import { describe, expect, it } from 'vitest'

import {
  APP_ROOT,
  LIVE_VENDORS,
  VENDOR_CRONS_ENABLED,
  VENDOR_MODE,
  assertVendorModeBoot,
  resolveAppRoot,
  resolveLiveVendors,
  resolveVendorCronsEnabled,
  resolveVendorMode,
  type MockedVendor,
  vendorBaseUrl,
} from './appEnvironment.util'

const LOCAL_URL = 'http://localhost:4000'
const DEV_WEBAPP_URL = 'https://dev.goodparty.org'
// In prod WEBAPP_ROOT_URL is the marketing origin (app routes 404 there).
const PROD_MARKETING_URL = 'https://goodparty.org'
// Canonical prod app origin APP_ROOT must resolve to.
const PROD_APP_URL = 'https://app.goodparty.org'

describe('resolveAppRoot', () => {
  it('uses APP_ROOT_URL when set (explicit override wins on non-prod)', () => {
    expect(
      resolveAppRoot({
        appRootUrl: LOCAL_URL,
        webappRootUrl: DEV_WEBAPP_URL,
        isProdDeploy: false,
      }),
    ).toBe(LOCAL_URL)
  })

  it('uses APP_ROOT_URL when set (explicit override wins on prod too)', () => {
    expect(
      resolveAppRoot({
        appRootUrl: 'https://custom.goodparty.org',
        webappRootUrl: PROD_MARKETING_URL,
        isProdDeploy: true,
      }),
    ).toBe('https://custom.goodparty.org')
  })

  it('falls back to WEBAPP_ROOT_URL on non-prod deploys when APP_ROOT_URL is unset', () => {
    expect(
      resolveAppRoot({
        appRootUrl: undefined,
        webappRootUrl: DEV_WEBAPP_URL,
        isProdDeploy: false,
      }),
    ).toBe(DEV_WEBAPP_URL)
  })

  it('keeps the prod app origin on prod deploys, NOT WEBAPP_ROOT_URL (the marketing origin)', () => {
    // Prod-safety guard: prod WEBAPP_ROOT_URL is the marketing site (where app
    // routes 404); APP_ROOT must stay app.goodparty.org.
    expect(
      resolveAppRoot({
        appRootUrl: undefined,
        webappRootUrl: PROD_MARKETING_URL,
        isProdDeploy: true,
      }),
    ).toBe(PROD_APP_URL)
  })

  it('falls back to the hardcoded prod default when nothing is set', () => {
    expect(
      resolveAppRoot({
        appRootUrl: undefined,
        webappRootUrl: undefined,
        isProdDeploy: false,
      }),
    ).toBe(PROD_APP_URL)
  })
})

describe('APP_ROOT (wired from env)', () => {
  // In the test env (.env.test) APP_ROOT_URL is unset, OTEL_SERVICE_ENVIRONMENT
  // is unset (non-prod), and WEBAPP_ROOT_URL=http://localhost:4000 — so the
  // module-level APP_ROOT must derive from WEBAPP_ROOT_URL, proving the non-prod
  // wiring that was previously broken (it used to hardcode app.goodparty.org).
  it('derives from WEBAPP_ROOT_URL on a non-prod (test) env', () => {
    expect(APP_ROOT).toBe(LOCAL_URL)
  })
})

describe('resolveVendorMode', () => {
  it('defaults to mock when OTEL_SERVICE_ENVIRONMENT is absent (local/test)', () => {
    expect(resolveVendorMode(undefined, undefined)).toBe('mock')
  })

  it('defaults to mock when OTEL_SERVICE_ENVIRONMENT is preview', () => {
    expect(resolveVendorMode('preview', undefined)).toBe('mock')
  })

  it('defaults to mock when OTEL_SERVICE_ENVIRONMENT is dev', () => {
    expect(resolveVendorMode('dev', undefined)).toBe('mock')
  })

  it('defaults to live when OTEL_SERVICE_ENVIRONMENT is prod', () => {
    expect(resolveVendorMode('prod', undefined)).toBe('live')
  })

  it('VENDOR_MODE=live on dev returns live (local live mode)', () => {
    expect(resolveVendorMode('dev', 'live')).toBe('live')
  })

  it('explicit VENDOR_MODE=live overrides local default', () => {
    expect(resolveVendorMode(undefined, 'live')).toBe('live')
  })

  it('prod ignores explicit VENDOR_MODE=mock — always live', () => {
    expect(resolveVendorMode('prod', 'mock')).toBe('live')
  })
})

describe('VENDOR_MODE (wired from env)', () => {
  // In .env.test OTEL_SERVICE_ENVIRONMENT is unset and VENDOR_MODE is unset,
  // so the module-level constant must resolve to 'mock'.
  it('resolves to mock in the test environment', () => {
    expect(VENDOR_MODE).toBe('mock')
  })
})

describe('vendorBaseUrl', () => {
  const LIVE = 'https://api.geoapify.com'

  it('returns the mock URL in mock mode', () => {
    // In .env.test VENDOR_MODE resolves to 'mock', so vendorBaseUrl routes
    // to the self-hosted vendor-mocks path.
    const result = vendorBaseUrl('geoapify', LIVE)
    expect(result).toMatch(/\/v1\/vendor-mocks\/geoapify$/)
    expect(result).not.toBe(LIVE)
  })
})

describe('resolveLiveVendors', () => {
  it('reads the list on dev, trimming spaces and empty entries', () => {
    expect(resolveLiveVendors('dev', ' scaleToWin, ,geoapify ')).toEqual(
      new Set(['scaleToWin', 'geoapify']),
    )
  })

  it.each([undefined, 'preview', 'prod'])(
    'ignores the list when the environment is %s',
    (environment) => {
      expect(resolveLiveVendors(environment, 'scaleToWin').size).toBe(0)
    },
  )

  it('is empty on dev with nothing set', () => {
    expect(resolveLiveVendors('dev', undefined).size).toBe(0)
  })

  it('throws on a vendor it does not know, so a typo fails the boot', () => {
    expect(() => resolveLiveVendors('dev', 'scaletowin')).toThrow(
      'Unknown vendor in LIVE_VENDORS: scaletowin',
    )
  })
})

describe('LIVE_VENDORS (wired from env)', () => {
  it('is empty in the test environment', () => {
    expect(LIVE_VENDORS.size).toBe(0)
  })
})

describe('resolveVendorCronsEnabled', () => {
  it('is true on prod (live vendors)', () => {
    expect(resolveVendorCronsEnabled(true, 'live')).toBe(true)
  })

  it('is true in mock mode on a non-prod deploy', () => {
    expect(resolveVendorCronsEnabled(false, 'mock')).toBe(true)
  })

  it('is false on a non-prod deploy in live mode', () => {
    expect(resolveVendorCronsEnabled(false, 'live')).toBe(false)
  })
})

describe('VENDOR_CRONS_ENABLED (wired from env)', () => {
  // .env.test is non-prod and mock, so the gate is open in tests.
  it('is true in the test environment', () => {
    expect(VENDOR_CRONS_ENABLED).toBe(true)
  })
})

describe('assertVendorModeBoot', () => {
  const noLiveVendors = new Set<MockedVendor>()

  it('passes for a deployed dev or preview that mocks every vendor', () => {
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'dev',
        vendorMode: 'mock',
        liveVendors: new Set<MockedVendor>(['scaleToWin']),
      }),
    ).not.toThrow()
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'preview',
        vendorMode: 'mock',
        liveVendors: noLiveVendors,
      }),
    ).not.toThrow()
  })

  it('rejects VENDOR_MODE=live on a dev deploy', () => {
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'dev',
        vendorMode: 'live',
        liveVendors: noLiveVendors,
      }),
    ).toThrow('VENDOR_MODE=live is not permitted on a dev deploy')
  })

  it('rejects VENDOR_MODE=live on a preview deploy', () => {
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'preview',
        vendorMode: 'live',
        liveVendors: noLiveVendors,
      }),
    ).toThrow('VENDOR_MODE=live is not permitted on a preview deploy')
  })

  it.each(['peerly', 'vercel', 'route53'] as const)(
    'rejects LIVE_VENDORS naming %s on dev',
    (vendor) => {
      expect(() =>
        assertVendorModeBoot({
          isDeployed: true,
          otelServiceEnvironment: 'dev',
          vendorMode: 'mock',
          liveVendors: new Set<MockedVendor>([vendor]),
        }),
      ).toThrow(`LIVE_VENDORS may not name ${vendor} on a dev deploy`)
    },
  )

  it('rejects LIVE_VENDORS naming a blocked vendor on preview', () => {
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'preview',
        vendorMode: 'mock',
        liveVendors: new Set<MockedVendor>(['peerly']),
      }),
    ).toThrow('LIVE_VENDORS may not name peerly on a preview deploy')
  })

  it('leaves the Scale to Win sandbox and other vendors live on dev', () => {
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'dev',
        vendorMode: 'mock',
        liveVendors: new Set<MockedVendor>([
          'scaleToWin',
          'geoapify',
          'callhub',
          'ses',
        ]),
      }),
    ).not.toThrow()
  })

  it('leaves prod alone', () => {
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'prod',
        vendorMode: 'live',
        liveVendors: new Set<MockedVendor>(['peerly', 'vercel', 'route53']),
      }),
    ).not.toThrow()
  })

  it('leaves a deploy with no known non-prod environment alone', () => {
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: undefined,
        vendorMode: 'live',
        liveVendors: noLiveVendors,
      }),
    ).not.toThrow()
    expect(() =>
      assertVendorModeBoot({
        isDeployed: true,
        otelServiceEnvironment: 'test',
        vendorMode: 'live',
        liveVendors: noLiveVendors,
      }),
    ).not.toThrow()
  })

  it('leaves a local process alone, so a script can drive live vendors', () => {
    // scripts/email-dev-e2e.ts boots an app context with these values against
    // real dev SES; it never goes through main.ts, but a local server with the
    // same env must also start.
    expect(() =>
      assertVendorModeBoot({
        isDeployed: false,
        otelServiceEnvironment: 'dev',
        vendorMode: 'live',
        liveVendors: noLiveVendors,
      }),
    ).not.toThrow()
  })
})
