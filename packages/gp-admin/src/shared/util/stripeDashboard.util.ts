import { GP_ENVIRONMENT, type GpEnvironment } from './gpEnvironment'

const STRIPE_DASHBOARD_URL = 'https://dashboard.stripe.com'

// Test-mode objects only open under /test in the Stripe dashboard.
export const stripeDashboardUrl = (path: string, livemode: boolean): string =>
  `${STRIPE_DASHBOARD_URL}${livemode ? '' : '/test'}/${path}`

// Prod gp-api runs on the live Stripe key; dev and previews run on the test
// key, so the Clerk org's environment says which dashboard holds a customer.
export const isStripeLivemode = (environment: GpEnvironment): boolean =>
  environment === GP_ENVIRONMENT.PROD
