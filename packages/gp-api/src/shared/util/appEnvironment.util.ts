import { requireEnv, getEnv } from 'src/shared/util/env.util'

enum AppEnv {
  PROD = 'production',
  DEV = 'development',
  LOCAL = 'local',
}
const CURRENT_ENV = process.env.NODE_ENV

// Set per-deploy in deploy/index.ts as one of 'preview' | 'dev' | 'prod'.
// This is the only env signal that reliably distinguishes a prod deploy from a
// non-prod deploy (NODE_ENV is pinned to 'production' in every Docker build —
// see the IS_PROD caution below).
export const OTEL_SERVICE_ENVIRONMENT = process.env.OTEL_SERVICE_ENVIRONMENT
export const IS_PROD_DEPLOY = OTEL_SERVICE_ENVIRONMENT === 'prod'

// Fail-closed allowlist of the known NON-prod deploys. Deliberately NOT
// `!IS_PROD_DEPLOY`: an absent or unexpected OTEL_SERVICE_ENVIRONMENT
// ('production', 'staging', undefined, a typo) is not in this list, so a
// test-only affordance gated on it DENIES rather than silently ungating prod.
//
// Pure (env-free) so a gate built on it can be tested against the values that
// matter ('prod', an absent one, a typo) without module-reset gymnastics,
// the way resolveAppRoot and resolveVendorMode below already are.
export const isNonProdDeploy = (
  otelServiceEnvironment: string | undefined,
): boolean =>
  otelServiceEnvironment === 'preview' || otelServiceEnvironment === 'dev'

export const IS_NON_PROD_DEPLOY = isNonProdDeploy(OTEL_SERVICE_ENVIRONMENT)

// Canonical prod user-facing app origin. In prod the webapp (Clerk-protected
// app routes such as /serve/welcome, /reset-password, /set-password) is served
// at app.goodparty.org, while WEBAPP_ROOT_URL is the MARKETING origin
// (https://goodparty.org) where those app routes 404. Prod therefore must NOT
// derive its app origin from WEBAPP_ROOT_URL.
const PROD_APP_ROOT = 'https://app.goodparty.org' as const

// User-facing app origin used to build links handed/emailed to users
// (magic-link, password reset, password set). Resolution order:
//   1. APP_ROOT_URL — explicit override (local .env / .env.test); always wins.
//   2. Non-prod deploys — WEBAPP_ROOT_URL, the per-env webapp origin the infra
//      already sets (https://dev.goodparty.org). That
//      is the host able to redeem env-scoped Clerk tickets. APP_ROOT_URL is
//      never set in any deployed env, so previously non-prod fell through to the
//      prod default below and dev links pointed at the prod app — a
//      dev-instance Clerk ticket opened on the prod host bounces to /login.
//   3. Prod deploys (and the final safety fallback) — PROD_APP_ROOT, kept
//      explicit because prod's WEBAPP_ROOT_URL is the marketing origin (see
//      above), so deriving prod from it would 404 every app link.
//
// Pure (env-free) so it can be unit-tested without module-reset gymnastics.
export function resolveAppRoot({
  appRootUrl,
  webappRootUrl,
  isProdDeploy,
}: {
  appRootUrl?: string
  webappRootUrl?: string
  isProdDeploy: boolean
}): string {
  return (
    appRootUrl ||
    (isProdDeploy ? PROD_APP_ROOT : webappRootUrl) ||
    PROD_APP_ROOT
  )
}

export const APP_ROOT = resolveAppRoot({
  appRootUrl: getEnv('APP_ROOT_URL'),
  webappRootUrl: getEnv('WEBAPP_ROOT_URL'),
  isProdDeploy: IS_PROD_DEPLOY,
})
export const WEBAPP_ROOT = requireEnv('WEBAPP_ROOT_URL') // marketing site
export const ASSET_DOMAIN = requireEnv('ASSET_DOMAIN')
export const WEBAPP_API_PATH = '/api/v1/'

// CAUTION: IS_PROD is true in EVERY Docker-built deploy (preview/dev/prod)
// because deploy/Dockerfile pins NODE_ENV=production for runtime performance.
// IS_PROD therefore only reliably distinguishes LOCAL vs DEPLOYED — not
// prod-deploy vs non-prod-deploy. For routing that needs to differ between
// actual deploys (Slack channels, telemetry env tags, prod-only data filters),
// use IS_PROD_DEPLOY or OTEL_SERVICE_ENVIRONMENT above.
export const IS_PROD = isEnvironment(AppEnv.PROD)
export const IS_DEV = isEnvironment(AppEnv.DEV)

function isEnvironment(env: AppEnv) {
  return CURRENT_ENV === env
}

// NODE_ENV is string | undefined — cannot constrain to AppEnv union without runtime check
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
export const CURRENT_ENVIRONMENT = CURRENT_ENV as AppEnv

// The API's own origin, used by vendorBaseUrl to route calls to in-process
// mocks. Only ever needed when VENDOR_MODE=mock (local/test), so localhost
// is the correct default.
const SELF_BASE_URL = `http://${process.env.HOST ?? 'localhost'}:${process.env.PORT ?? '3000'}`

const MOCKED_VENDORS = [
  'geoapify',
  'callhub',
  'peerly',
  'vercel',
  'route53',
  'ses',
  'scaleToWin',
] as const

export type MockedVendor = (typeof MOCKED_VENDORS)[number]

const isMockedVendor = (name: string): name is MockedVendor =>
  MOCKED_VENDORS.some((vendor) => vendor === name)

// Pure so it can be unit-tested without module-reset gymnastics.
// Prod is always live. Every other env defaults to mock; VENDOR_MODE=live
// overrides that for a local process that needs every vendor for real. A
// deployed dev or preview refuses it at boot: see assertVendorModeBoot.
export function resolveVendorMode(
  otelServiceEnvironment: string | undefined,
  vendorModeEnv: string | undefined,
): 'live' | 'mock' {
  if (otelServiceEnvironment === 'prod') return 'live'
  if (vendorModeEnv === 'live') return 'live'
  return 'mock'
}

export const VENDOR_MODE = resolveVendorMode(
  OTEL_SERVICE_ENVIRONMENT,
  process.env.VENDOR_MODE,
)

if (IS_PROD_DEPLOY && VENDOR_MODE === 'mock') {
  throw new Error('VENDOR_MODE=mock is not permitted on a prod deploy')
}

// Vendors a deployed non-prod environment must never reach for real: each one
// spends money (a Peerly send, a Vercel domain order, a Route53 registration),
// and a preview runs any open pull request's code.
const NON_PROD_BLOCKED_LIVE_VENDORS = ['peerly', 'vercel', 'route53'] as const

// Fails the startup of a deployed (Docker-built) dev or preview whose vendor
// configuration would reach one of those vendors for real. Prod is untouched.
//
// `isDeployed` is what separates a deploy from a local process: NODE_ENV pins
// to 'production' in every Docker build (see IS_PROD above), while a local
// server or a script that booted an app context to drive one live vendor
// (scripts/email-dev-e2e.ts, against real dev SES) does not. Only main.ts
// calls this.
//
// Pure so it can be tested against the values that matter without
// module-reset gymnastics.
export const assertVendorModeBoot = ({
  isDeployed,
  otelServiceEnvironment,
  vendorMode,
  liveVendors,
}: {
  isDeployed: boolean
  otelServiceEnvironment: string | undefined
  vendorMode: 'live' | 'mock'
  liveVendors: ReadonlySet<MockedVendor>
}): void => {
  if (!isDeployed) return
  if (!isNonProdDeploy(otelServiceEnvironment)) return
  if (vendorMode === 'live') {
    throw new Error(
      `VENDOR_MODE=live is not permitted on a ${otelServiceEnvironment} deploy`,
    )
  }
  const blocked = NON_PROD_BLOCKED_LIVE_VENDORS.filter((vendor) =>
    liveVendors.has(vendor),
  )
  if (blocked.length > 0) {
    throw new Error(
      `LIVE_VENDORS may not name ${blocked.join(', ')} on a ` +
        `${otelServiceEnvironment} deploy`,
    )
  }
}

// Crons that touch a vendor (robocall, P2P reconcile, CV status poll) run
// where the vendor is the real one on prod, or a mock anywhere else. A
// local process in live mode stays off so it never spends real vendor
// budget. Alerting and Slack-posting crons do NOT use this: they stay
// prod-only (see docs/scheduled-jobs.md).
//
// Pure so the three cases can be tested without module-reset gymnastics.
export const resolveVendorCronsEnabled = (
  isProdDeploy: boolean,
  vendorMode: 'live' | 'mock',
): boolean => isProdDeploy || vendorMode === 'mock'

export const VENDOR_CRONS_ENABLED = resolveVendorCronsEnabled(
  IS_PROD_DEPLOY,
  VENDOR_MODE,
)

// Vendors a dev deploy calls for real while every other vendor stays mocked,
// from the comma-separated LIVE_VENDORS (deploy/index.ts). Dev only: a
// preview runs any open pull request's code and tests must never reach a
// vendor, so the list is ignored everywhere else. VENDOR_MODE, and with it
// VENDOR_CRONS_ENABLED, is unchanged by it. An unknown name fails boot
// instead of quietly leaving that vendor mocked.
//
// Pure so it can be tested without module-reset gymnastics.
export const resolveLiveVendors = (
  otelServiceEnvironment: string | undefined,
  liveVendorsEnv: string | undefined,
): ReadonlySet<MockedVendor> => {
  if (otelServiceEnvironment !== 'dev' || !liveVendorsEnv) return new Set()
  const names = liveVendorsEnv
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
  const unknown = names.filter((name) => !isMockedVendor(name))
  if (unknown.length > 0) {
    throw new Error(`Unknown vendor in LIVE_VENDORS: ${unknown.join(', ')}`)
  }
  return new Set(names.filter(isMockedVendor))
}

export const LIVE_VENDORS = resolveLiveVendors(
  OTEL_SERVICE_ENVIRONMENT,
  process.env.LIVE_VENDORS,
)

// Whether calls to this vendor reach the real one here: everywhere in live
// mode, plus each LIVE_VENDORS entry on dev.
export const isVendorLive = (vendor: MockedVendor): boolean =>
  VENDOR_MODE === 'live' || LIVE_VENDORS.has(vendor)

// The organization rides in the mock's path, never in a live URL, so the mock
// can keep one caller's fixture state (a seeded failure, its request records)
// apart from every other test running against the same deploy.
export const vendorBaseUrl = (
  vendor: MockedVendor,
  liveUrl: string,
  organizationSlug?: string,
): string =>
  isVendorLive(vendor)
    ? liveUrl
    : organizationSlug
      ? `${SELF_BASE_URL}/v1/vendor-mocks/${vendor}/org/` +
        encodeURIComponent(organizationSlug)
      : `${SELF_BASE_URL}/v1/vendor-mocks/${vendor}`
