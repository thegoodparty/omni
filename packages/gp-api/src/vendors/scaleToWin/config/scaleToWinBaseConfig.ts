import { PinoLogger } from 'nestjs-pino'
import { isVendorLive, vendorBaseUrl } from '@/shared/util/appEnvironment.util'

export const S2W_API_BASE_URL = 'https://shared.app-api.scaletowin.com/api/v1'
const S2W_HTTP_TIMEOUT_MS = 30000

export const S2W_MOCK_API_KEY_ID = 'mock-key-id'
export const S2W_MOCK_API_KEY_SECRET = 'mock-key-secret'
export const S2W_MOCK_SUBACCOUNT_ID = 'mock-subaccount'

export type ScaleToWinCredentials = { username: string; password: string }

export class ScaleToWinBaseConfig {
  get baseUrl(): string {
    return vendorBaseUrl('scaleToWin', S2W_API_BASE_URL)
  }

  readonly httpTimeoutMs = S2W_HTTP_TIMEOUT_MS

  constructor(protected readonly logger: PinoLogger) {
    this.logger.setContext(this.constructor.name)
  }

  // Asserted at first use, not import: only dev holds these keys (for the
  // Scale to Win sandbox) until the main account is approved, so prod and
  // preview must still boot without them.
  get credentials(): ScaleToWinCredentials {
    if (!isVendorLive('scaleToWin')) {
      return {
        username: S2W_MOCK_API_KEY_ID,
        password: S2W_MOCK_API_KEY_SECRET,
      }
    }
    const { S2W_API_KEY_ID, S2W_API_KEY_SECRET } = process.env
    if (!S2W_API_KEY_ID || !S2W_API_KEY_SECRET) {
      throw new Error('Missing S2W_API_KEY_ID or S2W_API_KEY_SECRET config')
    }
    return { username: S2W_API_KEY_ID, password: S2W_API_KEY_SECRET }
  }

  // Whether credentials and subaccount would resolve, without throwing. The
  // sweep checks this once a run, so a deploy with no keys skips the run
  // instead of stopping every row on the missing-key error.
  get isConfigured(): boolean {
    return !isVendorLive('scaleToWin') || this.hasKeys
  }

  get subaccountId(): string {
    if (!isVendorLive('scaleToWin')) return S2W_MOCK_SUBACCOUNT_ID
    const { S2W_SUBACCOUNT_ID } = process.env
    if (!S2W_SUBACCOUNT_ID) {
      throw new Error('Missing S2W_SUBACCOUNT_ID config')
    }
    return S2W_SUBACCOUNT_ID
  }

  get hasKeys(): boolean {
    const { S2W_API_KEY_ID, S2W_API_KEY_SECRET, S2W_SUBACCOUNT_ID } =
      process.env
    return Boolean(S2W_API_KEY_ID && S2W_API_KEY_SECRET && S2W_SUBACCOUNT_ID)
  }
}
