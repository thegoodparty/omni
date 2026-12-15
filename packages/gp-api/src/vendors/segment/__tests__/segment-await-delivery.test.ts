import { describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { SegmentService } from '../segment.service'

const stubbedService = (deliveryError?: Error | string) => {
  const service = new SegmentService(createMockLogger())
  const analytics = service['analytics']
  const track = vi
    .spyOn(analytics, 'track')
    .mockImplementation((_params, callback) => {
      callback?.(deliveryError)
    })
  const flush = vi.spyOn(analytics, 'flush').mockResolvedValue(undefined)
  return { service, track, flush }
}

describe('SegmentService awaitDelivery', () => {
  it('resolves with the event once Segment delivered it', async () => {
    const { service, track, flush } = stubbedService()

    const sent = await service.trackEvent(
      1,
      'Some Event',
      { a: 1 },
      undefined,
      'message-1',
      { awaitDelivery: true },
    )

    expect(sent).toMatchObject({ event: 'Some Event', messageId: 'message-1' })
    expect(track).toHaveBeenCalledWith(sent, expect.any(Function))
    expect(flush).toHaveBeenCalledOnce()
  })

  it('rejects when Segment reports a failed delivery', async () => {
    const { service } = stubbedService(new Error('batch failed'))

    await expect(
      service.trackEvent(1, 'Some Event', {}, undefined, undefined, {
        awaitDelivery: true,
      }),
    ).rejects.toThrow('batch failed')
  })

  it('rejects with an Error when Segment reports a non-Error', async () => {
    const { service } = stubbedService('gave up')

    await expect(
      service.trackEvent(1, 'Some Event', {}, undefined, undefined, {
        awaitDelivery: true,
      }),
    ).rejects.toThrow(new Error('gave up'))
  })

  it('rejects when the flush fails', async () => {
    const { service, flush } = stubbedService()
    flush.mockRejectedValue(new Error('flush failed'))

    await expect(
      service.trackEvent(1, 'Some Event', {}, undefined, undefined, {
        awaitDelivery: true,
      }),
    ).rejects.toThrow('flush failed')
  })
})
