import { BadGatewayException, BadRequestException } from '@nestjs/common'
import { AxiosError, AxiosHeaders, AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import {
  CallhubErrorHandlingService,
  CallhubPermanentError,
  CallhubRecoverableError,
  CALLHUB_IMPORT_IN_PROGRESS_DETAIL,
  CALLHUB_LOW_CREDIT_DETAIL,
  isRecoverableCallhubError,
} from './callhubErrorHandling.service'

const axiosError = (status: number, data: unknown): AxiosError => {
  const config = { url: '/x', headers: new AxiosHeaders() }
  const response = {
    data,
    status,
    statusText: 'err',
    headers: {},
    config: config as AxiosResponse['config'],
  } as AxiosResponse
  return new AxiosError(
    'failed',
    'ERR',
    config as AxiosError['config'],
    {},
    response,
  )
}

describe('CallhubErrorHandlingService', () => {
  let service: CallhubErrorHandlingService

  beforeEach(() => {
    service = new CallhubErrorHandlingService()
  })

  it('rethrows an already-mapped HttpException unchanged', () => {
    const original = new BadRequestException('bad input')

    expect(() =>
      service.handleApiError({ error: original, logger: createMockLogger() }),
    ).toThrow(original)
  })

  it('maps an axios error to a 502 without echoing the upstream body', () => {
    const err = axiosError(400, { error_message: 'account 12345 secret' })

    let thrown: unknown
    try {
      service.handleApiError({ error: err, logger: createMockLogger() })
    } catch (e) {
      thrown = e
    }

    expect(thrown).toBeInstanceOf(BadGatewayException)
    const message = (thrown as BadGatewayException).message
    expect(message).toBe('CallHub API error')
    expect(message).not.toContain('secret')
  })

  it('uses the caller customMessage when provided', () => {
    const err = axiosError(500, { detail: 'throttled' })

    let thrown: unknown
    try {
      service.handleApiError({
        error: err,
        customMessage: 'CallHub number rental failed',
        logger: createMockLogger(),
      })
    } catch (e) {
      thrown = e
    }

    expect((thrown as BadGatewayException).message).toBe(
      'CallHub number rental failed',
    )
  })

  it('maps a non-axios error to a generic 502', () => {
    expect(() =>
      service.handleApiError({
        error: new Error('socket hang up'),
        logger: createMockLogger(),
      }),
    ).toThrow(BadGatewayException)
  })

  // The permanent subclass is what the robocall sweeps read to decide "fail the
  // run" vs "retry". A misclassified transient blip would permanently fail (and
  // void + email) a recoverable run.
  describe('permanent vs transient classification', () => {
    const classify = (status: number): unknown => {
      try {
        service.handleApiError({
          error: axiosError(status, {}),
          logger: createMockLogger(),
        })
      } catch (e) {
        return e
      }
    }

    it.each([400, 402, 403, 404])('classifies %i as permanent', (status) => {
      expect(classify(status)).toBeInstanceOf(CallhubPermanentError)
    })

    // 401 (auth) and 408 (timeout) are recoverable and must stay transient, so
    // an auth/timeout blip retries rather than permanently failing the run.
    it.each([401, 408, 429, 500, 502, 503])(
      'classifies %i as transient (retryable, not permanent)',
      (status) => {
        const thrown = classify(status)
        expect(thrown).toBeInstanceOf(BadGatewayException)
        expect(thrown).not.toBeInstanceOf(CallhubPermanentError)
      },
    )

    // CallHub reports its calls-per-second throttle as a 400, not a 429, so the
    // status alone reads it as permanent. The robocall send sweep acts on that
    // by voiding the hold and terminating a paid run (outreachId 83747,
    // 2026-09-29), which is why the body has to be consulted.
    const classifyBody = (
      status: number,
      data: Record<string, unknown>,
    ): unknown => {
      try {
        service.handleApiError({
          error: axiosError(status, data),
          logger: createMockLogger(),
        })
      } catch (e) {
        return e
      }
    }

    const classifyRaw = (data: unknown): unknown => {
      try {
        service.handleApiError({
          error: axiosError(400, data),
          logger: createMockLogger(),
        })
      } catch (e) {
        return e
      }
    }

    it('classifies a 400 over_cps_limit throttle as transient', () => {
      const thrown = classifyBody(400, { detail: 'over_cps_limit' })

      expect(thrown).toBeInstanceOf(BadGatewayException)
      expect(thrown).not.toBeInstanceOf(CallhubPermanentError)
    })

    it('carries the over_cps_limit detail on a CallhubRecoverableError so the send sweep can back off', () => {
      const thrown = classifyBody(400, { detail: 'over_cps_limit' })
      expect(thrown).toBeInstanceOf(CallhubRecoverableError)
      expect((thrown as CallhubRecoverableError).callhubDetail).toBe(
        'over_cps_limit',
      )
    })

    // 2026-11-02, outreachId 89502: a second robocall staged while another
    // bulk import was running; CallHub answered 400 with a bare message array.
    it('classifies a 400 "import in progress" body as transient', () => {
      const thrown = classifyRaw([
        'Your 2 contact list(s) import is currently in progress. Please wait for it to complete before starting a new import.',
      ])
      expect(thrown).toBeInstanceOf(CallhubRecoverableError)
      expect(thrown).not.toBeInstanceOf(CallhubPermanentError)
      expect((thrown as CallhubRecoverableError).callhubDetail).toBe(
        CALLHUB_IMPORT_IN_PROGRESS_DETAIL,
      )
    })

    it('still classifies other 400 array bodies as permanent', () => {
      expect(classifyRaw(['Invalid phonebook'])).toBeInstanceOf(
        CallhubPermanentError,
      )
    })

    // 2026-12-10, ENG-11880: CallHub answered the robocall number rental with
    // its generic retryable 400, nesting the text at data.data.error. Neither
    // reader above looked there, so the blip became a permanent 502.
    it('classifies the nested generic "try again" 400 as transient', () => {
      const thrown = classifyBody(400, {
        data: {
          error:
            'Something went wrong, please try again. If problem persists, please contact support',
        },
      })

      expect(thrown).toBeInstanceOf(CallhubRecoverableError)
      expect(thrown).not.toBeInstanceOf(CallhubPermanentError)
    })

    it('still classifies a genuine nested 400 as permanent', () => {
      expect(
        classifyBody(400, { data: { error: 'Invalid campaign_type' } }),
      ).toBeInstanceOf(CallhubPermanentError)
    })

    // 2026-12-25, ENG-12020: CallHub refused the number rental with its
    // nested low-credit prose. It is permanent (a second rental cannot help),
    // but carries the shared low_credit code so the route can alert CAS.
    it('classifies the nested low-credit 400 as permanent low_credit', () => {
      const thrown = classifyBody(400, {
        data: {
          error:
            'Error: You do not have enough credits to buy this number. ' +
            'Please <a href="/billing/">add credits</a> to your account now.',
        },
      })

      expect(thrown).toBeInstanceOf(CallhubPermanentError)
      expect((thrown as CallhubPermanentError).callhubDetail).toBe(
        CALLHUB_LOW_CREDIT_DETAIL,
      )
    })

    // The nested error is vendor-supplied, so it is not guaranteed to be a
    // string either.
    it('treats a non-string nested error as permanent rather than throwing', () => {
      expect(
        classifyBody(400, { data: { error: { message: 'try again' } } }),
      ).toBeInstanceOf(CallhubPermanentError)
    })

    it('still classifies other 400 detail codes as permanent', () => {
      expect(
        classifyBody(400, { detail: 'Status already changed!' }),
      ).toBeInstanceOf(CallhubPermanentError)
      expect(classifyBody(400, { detail: 'low_credit' })).toBeInstanceOf(
        CallhubPermanentError,
      )
    })

    it('exposes the CallHub detail on the permanent error so callers can act on it', () => {
      const thrown = classifyBody(400, { detail: 'low_credit' })
      expect(thrown).toBeInstanceOf(CallhubPermanentError)
      expect((thrown as CallhubPermanentError).callhubDetail).toBe('low_credit')
    })

    // The detail is vendor-supplied, so it is not guaranteed to be a string.
    it('treats a non-string detail as permanent rather than throwing', () => {
      expect(
        classifyBody(400, { detail: { code: 'over_cps_limit' } }),
      ).toBeInstanceOf(CallhubPermanentError)
    })

    it('does not store a non-string detail on the permanent error', () => {
      const thrown = classifyBody(400, { detail: { code: 'x' } })
      expect(thrown).toBeInstanceOf(CallhubPermanentError)
      expect((thrown as CallhubPermanentError).callhubDetail).toBeUndefined()
    })
  })

  // The rental path retries once on this answer, so the predicate is the one
  // place that decides what may be repeated: a request CallHub refused before
  // processing (4xx), never a 5xx or a network failure that may have executed.
  describe('isRecoverableCallhubError', () => {
    it('is true for the nested generic "try again" 400', () => {
      expect(
        isRecoverableCallhubError(
          axiosError(400, {
            data: {
              error: 'Something went wrong, please try again.',
            },
          }),
        ),
      ).toBe(true)
    })

    it('is true for a body-recoverable detail and for a 429', () => {
      expect(
        isRecoverableCallhubError(
          axiosError(400, { detail: 'over_cps_limit' }),
        ),
      ).toBe(true)
      expect(isRecoverableCallhubError(axiosError(429, {}))).toBe(true)
    })

    it('is false for a permanent 400', () => {
      expect(
        isRecoverableCallhubError(
          axiosError(400, { data: { error: 'Invalid' } }),
        ),
      ).toBe(false)
    })

    it('is false for the nested low-credit 400 so a rental is not retried', () => {
      expect(
        isRecoverableCallhubError(
          axiosError(400, {
            data: {
              error:
                'Error: You do not have enough credits to buy this number.',
            },
          }),
        ),
      ).toBe(false)
    })

    it('is false for a 408 request timeout, which may have executed', () => {
      // 408 stays transient for handleApiError (a non-repeating caller is
      // unchanged) but is not repeat-safe: CallHub may have processed the
      // request before we stopped waiting.
      expect(isRecoverableCallhubError(axiosError(408, {}))).toBe(false)
      expect(isRecoverableCallhubError(axiosError(401, {}))).toBe(true)
    })

    it('is false for a 5xx and for a network failure with no response', () => {
      expect(isRecoverableCallhubError(axiosError(502, {}))).toBe(false)
      expect(isRecoverableCallhubError(new AxiosError('Network Error'))).toBe(
        false,
      )
    })

    it('is true for an already-mapped recoverable error and false for a permanent one', () => {
      expect(
        isRecoverableCallhubError(new CallhubRecoverableError('throttled')),
      ).toBe(true)
      expect(isRecoverableCallhubError(new CallhubPermanentError('bad'))).toBe(
        false,
      )
    })
  })
})
