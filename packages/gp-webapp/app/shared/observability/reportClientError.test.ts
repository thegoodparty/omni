import { beforeEach, describe, expect, it, vi } from 'vitest'

const { faro, LogLevel } = vi.hoisted(() => ({
  faro: {
    api: { pushError: vi.fn(), pushLog: vi.fn(), pushMeasurement: vi.fn() },
  },
  LogLevel: { WARN: 'warn' },
}))

vi.mock('@grafana/faro-web-sdk', () => ({ faro, LogLevel }))

import {
  reportClientError,
  reportClientInterruption,
  reportClientMeasurement,
} from './reportClientError'

describe('reportClientError', () => {
  beforeEach(() => vi.clearAllMocks())

  it('pushes the error to Faro with its attributes as string context', () => {
    const error = new Error('Connection closed')

    reportClientError(error, { step: 'priorities', attempt: 2 })

    expect(faro.api.pushError).toHaveBeenCalledWith(error, {
      context: { step: 'priorities', attempt: '2' },
    })
  })

  it('wraps a thrown non-Error so Faro still gets a message', () => {
    reportClientError('plain string')

    expect(faro.api.pushError.mock.calls[0]?.[0]).toEqual(
      new Error('plain string'),
    )
  })

  // A request that went out without a session is a signed-out state, and the
  // request layer already sends the user to sign in: reporting it made each dead
  // session file a "new front-end error" alert (ENG-11674).
  it('does not report a 401 for a request with no session', () => {
    reportClientError(
      {
        message: '[GET] "/api/v1/onboarding/voter-issues": 401',
        response: { status: 401 },
        data: { message: 'Unauthorized', statusCode: 401 },
      },
      { context: 'onboarding.voterIssues.fetch' },
    )

    expect(faro.api.pushError).not.toHaveBeenCalled()
  })

  it('still reports a 401 that names its own reason', () => {
    const invalidPassword = {
      message: 'Invalid password',
      response: { status: 401 },
      data: { message: 'Invalid password', statusCode: 401 },
    }

    reportClientError(invalidPassword)

    expect(faro.api.pushError).toHaveBeenCalled()
  })
})

describe('reportClientInterruption', () => {
  beforeEach(() => vi.clearAllMocks())

  // A dropped connection is a log line, never an exception: the exception
  // stream is what the front-end error alerts page on (ENG-11724).
  it('logs it at warn level and pushes no exception', () => {
    reportClientInterruption('chat stream interrupted', {
      surface: 'campaign-manager-chat',
      step: 'iterate',
    })

    expect(faro.api.pushLog).toHaveBeenCalledWith(['chat stream interrupted'], {
      level: 'warn',
      context: { surface: 'campaign-manager-chat', step: 'iterate' },
    })
    expect(faro.api.pushError).not.toHaveBeenCalled()
  })
})

describe('reportClientMeasurement', () => {
  beforeEach(() => vi.clearAllMocks())

  // The prod stream stores measurements but not interruption log lines, so a
  // failure kept out of the exception stream is counted here (ENG-11836).
  it('pushes a count measurement and no exception', () => {
    reportClientMeasurement('checkout_payment_interrupted', {
      stripeError: { message: 'Your security code is incomplete.', code: null },
    })

    expect(faro.api.pushMeasurement).toHaveBeenCalledWith(
      {
        type: 'checkout_payment_interrupted',
        values: { count: 1 },
      },
      {
        context: {
          stripeError:
            '{"message":"Your security code is incomplete.","code":null}',
        },
      },
    )
    expect(faro.api.pushError).not.toHaveBeenCalled()
  })
})
