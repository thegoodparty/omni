import { BadGatewayException, HttpException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { isPeerlyApiError, PeerlyApiException } from './peerlyApiError.util'

describe('isPeerlyApiError', () => {
  it('recognizes the exception PeerlyErrorHandlingService throws', () => {
    expect(isPeerlyApiError(new PeerlyApiException('Peerly API ERROR'))).toBe(
      true,
    )
    expect(
      isPeerlyApiError(new PeerlyApiException('Peerly API error: 400')),
    ).toBe(true)
  })

  it('stays a BadGatewayException for every caller that catches that', () => {
    const error = new PeerlyApiException('Peerly API ERROR')

    expect(error).toBeInstanceOf(BadGatewayException)
    expect(error.getStatus()).toBe(502)
  })

  it('ignores another HTTP failure', () => {
    expect(isPeerlyApiError(new BadGatewayException('Segment is down'))).toBe(
      false,
    )
  })

  it('ignores a plain Error dressed with the same message', () => {
    expect(isPeerlyApiError(new Error('Peerly API ERROR'))).toBe(false)
  })

  it('ignores a non-error value', () => {
    expect(isPeerlyApiError('Peerly API ERROR')).toBe(false)
    expect(isPeerlyApiError(undefined)).toBe(false)
  })

  it('ignores the exception classes callers ask for explicitly', () => {
    class Reframed extends HttpException {
      constructor() {
        super('Failed to assign list to P2P job', 502)
      }
    }
    expect(isPeerlyApiError(new Reframed())).toBe(false)
  })
})
