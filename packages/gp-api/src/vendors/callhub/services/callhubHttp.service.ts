import { HttpService } from '@nestjs/axios'
import { Injectable } from '@nestjs/common'
import { AxiosRequestConfig, AxiosResponse, isAxiosError } from 'axios'
import FormData from 'form-data'
import { firstValueFrom } from 'rxjs'
import { PinoLogger } from 'nestjs-pino'
import { CallhubBaseConfig } from '../config/callhubBaseConfig'

const MAX_RETRIES = 2
const RETRY_BASE_DELAY_MS = 1000
// Plain numbers, not HttpStatus: axios reports status as a number, and
// comparing that to the HttpStatus enum trips no-unsafe-enum-comparison.
const HTTP_TOO_MANY_REQUESTS = 429
const HTTP_SERVER_ERROR_MIN = 500

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

// Thin wrapper over the CallHub REST API: attaches the static token + base URL
// and retries the aggressive 429 throttling (and transient 5xx) with a short
// backoff. Callers do the Zod parsing and error mapping.
@Injectable()
export class CallhubHttpService extends CallhubBaseConfig {
  constructor(
    protected readonly logger: PinoLogger,
    private readonly httpService: HttpService,
  ) {
    super(logger)
  }

  private baseConfig(config?: AxiosRequestConfig): AxiosRequestConfig {
    return {
      ...config,
      baseURL: this.baseUrl,
      // A caller sets the timeout for its own request; the configured one is
      // the default. The rental's rented-number read caps it.
      timeout: config?.timeout ?? this.httpTimeoutMs,
      headers: {
        Authorization: `Token ${this.apiKey}`,
        ...config?.headers,
      },
    }
  }

  // A 429 (throttle) is rejected before the request is processed, so retrying
  // is always safe. A 5xx may have already executed the request, so it is only
  // retried for idempotent GETs — retrying a POST (rent, import, upload)
  // could double a billable side effect.
  private isRetryable(error: unknown, retryServerErrors: boolean): boolean {
    if (!isAxiosError(error)) return false
    const status = error.response?.status
    if (status === HTTP_TOO_MANY_REQUESTS) return true
    return (
      retryServerErrors &&
      status !== undefined &&
      status >= HTTP_SERVER_ERROR_MIN
    )
  }

  private async withRetry<T>(
    send: () => Promise<AxiosResponse<T>>,
    opts: { retryServerErrors: boolean; allowRetry: boolean },
  ): Promise<AxiosResponse<T>> {
    let lastError: unknown
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await send()
      } catch (error) {
        lastError = error
        const canRetry =
          opts.allowRetry && this.isRetryable(error, opts.retryServerErrors)
        if (attempt === MAX_RETRIES || !canRetry) throw error
        await sleep(RETRY_BASE_DELAY_MS * (attempt + 1))
      }
    }
    throw lastError
  }

  // `retry: false` is for a read whose result only sharpens a rare retry: the
  // shared 429/5xx backoff can otherwise add seconds to a caller that cannot
  // wait for it.
  async get<T>(
    path: string,
    config?: AxiosRequestConfig,
    opts?: { retry?: boolean },
  ): Promise<T> {
    const res = await this.withRetry<T>(
      () =>
        firstValueFrom(this.httpService.get<T>(path, this.baseConfig(config))),
      { retryServerErrors: true, allowRetry: opts?.retry ?? true },
    )
    return res.data
  }

  async post<T>(
    path: string,
    body?: unknown,
    config?: AxiosRequestConfig,
  ): Promise<T> {
    // A multipart stream (FormData) is consumed on the first send and can't be
    // replayed, so a retried POST would send an empty body — don't retry it.
    // A future POST carrying a raw stream must extend this guard likewise.
    const res = await this.withRetry<T>(
      () =>
        firstValueFrom(
          this.httpService.post<T>(path, body, this.baseConfig(config)),
        ),
      { retryServerErrors: false, allowRetry: !(body instanceof FormData) },
    )
    return res.data
  }

  async put<T>(
    path: string,
    body?: unknown,
    config?: AxiosRequestConfig,
  ): Promise<T> {
    // Retry only the throttle (429, rejected before processing so safe), not
    // 5xx — a PUT that transitions state (e.g. a voice-broadcast START) may
    // have already executed, and re-sending could re-trigger the side effect.
    const res = await this.withRetry<T>(
      () =>
        firstValueFrom(
          this.httpService.put<T>(path, body, this.baseConfig(config)),
        ),
      { retryServerErrors: false, allowRetry: true },
    )
    return res.data
  }

  async patch<T>(
    path: string,
    body?: unknown,
    config?: AxiosRequestConfig,
  ): Promise<T> {
    // Retry only the throttle (429), not 5xx — same rule as put: a PATCH that
    // sets a field is idempotent on its own, but we don't assume every callsite
    // is side-effect free, so a 5xx that may have applied is not re-sent.
    const res = await this.withRetry<T>(
      () =>
        firstValueFrom(
          this.httpService.patch<T>(path, body, this.baseConfig(config)),
        ),
      { retryServerErrors: false, allowRetry: true },
    )
    return res.data
  }
}
