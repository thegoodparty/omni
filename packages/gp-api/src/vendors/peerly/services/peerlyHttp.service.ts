import { HttpService } from '@nestjs/axios'
import { BadGatewayException, Injectable } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { Timeout } from '@nestjs/schedule'
import { format } from '@redtea/format-axios-error'
import { AxiosError, AxiosRequestConfig, AxiosResponse } from 'axios'
import { Methods } from 'http-constants-ts'
import { PinoLogger } from 'nestjs-pino'
import { Observable, lastValueFrom, retry, timer } from 'rxjs'
import { isAxiosResponse } from '@/shared/util/http.util'
import { PeerlyBaseConfig } from '../config/peerlyBaseConfig'
import { PeerlyAuthenticatedUser } from '../peerly.types'

const RETRY_MAX = 3

const { EXPLICITLY_LOG_PEERLY_TOKEN } = process.env

/**
 * Redacts a secret token for logging. Even when EXPLICITLY_LOG_PEERLY_TOKEN is
 * enabled for debugging, we never emit the full token — only a short prefix
 * plus length so the value can be correlated without leaking the secret.
 */
function redactToken(token: string | null): string {
  if (!token) {
    return '<empty>'
  }
  const prefix = token.slice(0, 6)
  return `${prefix}…(redacted, len=${token.length})`
}

interface DecodedPeerlyToken {
  email: string
  username: string
  user_id: number
  exp: number
}

interface PeerlyAuthenticationResponseBody {
  user: PeerlyAuthenticatedUser
  root_accounts: string[]
  token: string
}

export interface PeerlyRequestOptions {
  retry: boolean
}

@Injectable()
export class PeerlyHttpService extends PeerlyBaseConfig {
  private token: string | null = null
  private tokenExpiry: number | null = null
  private authenticatedUser: PeerlyAuthenticatedUser | null = null
  private readonly tokenRenewalThreshold = 5 * 60

  constructor(
    protected readonly logger: PinoLogger,
    private readonly httpService: HttpService,
    private readonly jwtService: JwtService,
  ) {
    super(logger)
  }

  private isRetryableError(error: AxiosError): boolean {
    return error.code === 'ECONNABORTED'
      ? true
      : error.response?.status === 429
        ? true
        : !error.response
          ? error.code !== 'ERR_CANCELED'
          : error.response.status >= 500
  }

  @Timeout(0)
  async authenticate() {
    await this.renewToken()
  }

  async get<T>(
    path: string,
    config?: AxiosRequestConfig,
    options?: PeerlyRequestOptions,
  ): Promise<AxiosResponse<T>> {
    return this.request<T>(Methods.GET, path, undefined, config, options)
  }

  async post<T>(
    path: string,
    data?: unknown,
    config?: AxiosRequestConfig,
    options?: PeerlyRequestOptions,
  ): Promise<AxiosResponse<T>> {
    return this.request<T>(Methods.POST, path, data, config, options)
  }

  async put<T>(
    path: string,
    data?: unknown,
    config?: AxiosRequestConfig,
  ): Promise<AxiosResponse<T>> {
    return this.request<T>(Methods.PUT, path, data, config)
  }

  async delete<T>(
    path: string,
    config?: AxiosRequestConfig,
  ): Promise<AxiosResponse<T>> {
    return this.request<T>(Methods.DELETE, path, undefined, config)
  }

  private async request<T>(
    method: string,
    path: string,
    data: unknown,
    config?: AxiosRequestConfig,
    options?: PeerlyRequestOptions,
  ): Promise<AxiosResponse<T>> {
    const mergedConfig = await this.getAuthenticatedConfig(config)
    const url = `${this.baseUrl}${path}`
    this.logRequest(method, url, data, mergedConfig)
    const response$ = this.httpService.request<T>({
      ...mergedConfig,
      method,
      url,
      data,
    })
    return lastValueFrom(
      options?.retry === false ? response$ : this.withRetry(response$),
    )
  }

  /**
   * The one retry policy every Peerly call gets. The login below reuses it
   * rather than going without: a 502 from Peerly's edge is the same transient
   * failure on /token-auth as on any other path, and the login gates all of
   * them.
   */
  private withRetry<T>(
    response$: Observable<AxiosResponse<T>>,
  ): Observable<AxiosResponse<T>> {
    return response$.pipe(
      retry({
        count: RETRY_MAX,
        delay: (error: AxiosError, retryCount: number) => {
          if (!this.isRetryableError(error)) throw error
          this.logger.warn(
            {
              retryCount,
              code: error.code,
              status: error.response?.status,
            },
            `Peerly API request retry attempt ${retryCount}`,
          )
          return timer(Math.pow(2, retryCount) * 100)
        },
      }),
    )
  }

  validateResponse<T>(
    data: unknown,
    dto: { create: (data: unknown) => T },
    context: string,
  ): T {
    try {
      return dto.create(data)
    } catch (error) {
      this.logger.error({ error }, `${context} response validation failed:`)
      throw new BadGatewayException(
        `Invalid ${context} response from Peerly API`,
      )
    }
  }

  private shouldRenewToken(): boolean {
    return Boolean(
      !this.token ||
      !this.tokenExpiry ||
      this.tokenExpiry - Math.floor(Date.now() / 1000) <=
        this.tokenRenewalThreshold,
    )
  }

  private async renewToken(): Promise<void> {
    try {
      const response: AxiosResponse<PeerlyAuthenticationResponseBody> =
        await lastValueFrom(
          this.withRetry(
            this.httpService.post<PeerlyAuthenticationResponseBody>(
              `${this.baseUrl}/token-auth`,
              {
                email: this.email,
                password: this.password,
              },
              { timeout: this.httpTimeoutMs },
            ),
          ),
        )
      const { data } = response
      if (!data) {
        this.logger.error('No data received from Peerly token-auth endpoint')
        throw new Error('Peerly token renewal failed: No data received')
      }

      const { token } = data

      if (token) {
        const decodedToken: DecodedPeerlyToken = this.jwtService.decode(token)
        if (
          decodedToken &&
          typeof decodedToken === 'object' &&
          'exp' in decodedToken
        ) {
          this.token = token
          this.tokenExpiry = decodedToken.exp as number
          this.authenticatedUser = data.user ?? null
          this.logger.debug(
            `Successfully renewed Peerly token${
              EXPLICITLY_LOG_PEERLY_TOKEN === 'true'
                ? ` => ${redactToken(this.token)}`
                : ''
            }`,
          )
        } else {
          this.logger.error('Token renewal response did not contain expiry')
          throw new Error('Peerly token renewal failed: No expiry received')
        }
      } else {
        this.logger.error('Token renewal response did not contain a token')
        throw new Error('Peerly token renewal failed: No token received')
      }
    } catch (error) {
      this.logger.error(
        { data: isAxiosResponse(error) ? format(error) : error },
        'Failed to renew Peerly token',
      )
      throw new Error('Peerly token renewal failed')
    }
  }

  // A token inside the renewal window still works until its own exp, so it is
  // usable for the calls that follow a failed refresh.
  private hasUsableToken(): boolean {
    return Boolean(
      this.token &&
      this.tokenExpiry &&
      this.tokenExpiry - Math.floor(Date.now() / 1000) > 0,
    )
  }

  private async getToken(): Promise<string> {
    if (this.shouldRenewToken()) {
      try {
        await this.renewToken()
      } catch (error) {
        // Failing the caller here takes down every Peerly path on this
        // container for the five minutes the current token still has left.
        // Serve it instead and let the next call try the refresh again.
        if (!this.hasUsableToken()) throw error
        this.logger.warn(
          { error },
          'Peerly token renewal failed; using the cached token until it expires',
        )
      }
    }
    if (!this.token) {
      throw new Error('No valid Peerly token available')
    }
    return this.token
  }

  // Some Peerly writes (request_canvassers) validate fields against the
  // API login's own user record, so callers need who we authenticate as.
  // A user-less auth response only fails THIS path: re-auth once per call
  // rather than throwing in renewToken, which would take down every
  // Peerly call for the token's lifetime over a field only this needs.
  async getAuthenticatedUser(): Promise<PeerlyAuthenticatedUser> {
    await this.getToken()
    if (!this.authenticatedUser) {
      await this.renewToken()
    }
    if (!this.authenticatedUser) {
      throw new Error('Peerly token-auth response did not include a user')
    }
    return this.authenticatedUser
  }

  private async getAuthorizationHeader() {
    return { Authorization: `JWT ${await this.getToken()}` }
  }

  private async getAuthenticatedConfig(
    overrides?: AxiosRequestConfig,
  ): Promise<AxiosRequestConfig> {
    const authHeaders = await this.getAuthorizationHeader()
    return {
      timeout: this.httpTimeoutMs,
      ...overrides,
      headers: {
        ...authHeaders,
        ...overrides?.headers,
      },
    }
  }

  private logRequest(
    method: (typeof Methods)[keyof typeof Methods],
    url: string,
    data: unknown,
    config: AxiosRequestConfig,
  ) {
    // Never emit the bearer token to logs. This path fires on every outbound
    // request, so strip the Authorization header before logging the config.
    const { headers, ...safeConfig } = config
    const safeHeaders: Record<string, unknown> = { ...headers }
    delete safeHeaders.Authorization
    // Agent creation sends a password in the body.
    const safeData =
      data && typeof data === 'object' && 'password' in data
        ? { ...data, password: '[redacted]' }
        : data
    this.logger.debug(
      {
        data: {
          url,
          method,
          data: safeData,
          config: { ...safeConfig, headers: safeHeaders },
        },
      },
      'Initializing Peerly HTTP request:',
    )
  }
}
