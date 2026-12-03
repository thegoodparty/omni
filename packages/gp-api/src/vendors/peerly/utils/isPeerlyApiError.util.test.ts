import { BadGatewayException, HttpException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { isPeerlyApiError } from './isPeerlyApiError.util'

describe('isPeerlyApiError', () => {
  it('recognizes the exception PeerlyErrorHandlingService throws', () => {
    expect(
      isPeerlyApiError(new BadGatewayException('Peerly API error: 400')),
    ).toBe(true)
  })

  it('ignores another HTTP failure carrying a different message', () => {
    expect(isPeerlyApiError(new BadGatewayException('Segment is down'))).toBe(
      false,
    )
  })

  it('ignores a plain Error', () => {
    expect(isPeerlyApiError(new Error('Peerly API error: 400'))).toBe(false)
  })

  it('ignores a non-error value', () => {
    expect(isPeerlyApiError('Peerly API error: 400')).toBe(false)
    expect(isPeerlyApiError(undefined)).toBe(false)
  })

  it('matches a subclass of HttpException', () => {
    class VendorError extends HttpException {
      constructor() {
        super('Peerly API error: 500', 502)
      }
    }
    expect(isPeerlyApiError(new VendorError())).toBe(true)
  })
})
