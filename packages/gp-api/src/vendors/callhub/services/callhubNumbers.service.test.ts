import { BadGatewayException } from '@nestjs/common'
import {
  AxiosError,
  AxiosHeaders,
  AxiosRequestConfig,
  AxiosResponse,
} from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import {
  CallhubErrorHandlingService,
  CallhubPermanentError,
  CALLHUB_LOW_CREDIT_DETAIL,
} from './callhubErrorHandling.service'
import { CallhubHttpService } from './callhubHttp.service'
import { CallhubNumbersService } from './callhubNumbers.service'

const rentedPage = (results: Array<Record<string, unknown>>) => ({
  count: results.length,
  next: null,
  previous: null,
  results,
})

const createAxiosError = (
  data: Record<string, unknown> | undefined,
  status = 500,
): AxiosError => {
  const config: AxiosRequestConfig = { url: '/x', headers: new AxiosHeaders() }
  const response: AxiosResponse = {
    data,
    status,
    statusText: 'err',
    headers: {},
    config: config as AxiosResponse['config'],
  }
  return new AxiosError(
    'Request failed',
    'ERR_BAD_RESPONSE',
    config as AxiosError['config'],
    {},
    response,
  )
}

describe('CallhubNumbersService', () => {
  let service: CallhubNumbersService
  let http: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    http = { get: vi.fn(), post: vi.fn() }
    // The retry reads the account's rented numbers before and after the POST.
    http.get.mockResolvedValue(rentedPage([]))
    service = new CallhubNumbersService(
      createMockLogger(),
      http as unknown as CallhubHttpService,
      new CallhubErrorHandlingService(),
    )
  })

  describe('rentNumber', () => {
    it('rents a VOICE_BROADCAST number for the requested area code', async () => {
      http.post.mockResolvedValue({
        phone_number: '+15125550143',
        country: 'US',
        region: 'TX',
        is_active: true,
        api_monthly_rental_charge: 1.15,
        // Extra fields CallHub returns are stripped by the schema.
        some_unmodeled_field: 'ignored',
      })

      const result = await service.rentNumber({
        countryIso: 'US',
        areaCodePrefix: '512',
      })

      expect(http.post).toHaveBeenCalledWith('/v1/numbers/rent/', {
        country_iso: 'US',
        phone_number_prefix: '512',
        campaign_type: 'VOICE_BROADCAST',
      })
      expect(result.phone_number).toBe('+15125550143')
      expect(result).not.toHaveProperty('some_unmodeled_field')
    })

    it('maps a CallHub failure to a 502', async () => {
      http.post.mockRejectedValue(
        createAxiosError({ error_message: 'no inventory' }, 400),
      )

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
    })

    it('retries without the prefix for a national number when CallHub has no inventory for the area code', async () => {
      http.post
        .mockRejectedValueOnce(
          createAxiosError(
            {
              data: {
                error:
                  'We are currently unable to offer your requested numbers',
              },
            },
            400,
          ),
        )
        .mockResolvedValueOnce({
          phone_number: '+12025550147',
          country: 'US',
          region: 'DC',
          is_active: true,
        })

      const result = await service.rentNumber({
        countryIso: 'US',
        areaCodePrefix: '212',
      })

      expect(http.post).toHaveBeenCalledTimes(2)
      expect(http.post).toHaveBeenNthCalledWith(1, '/v1/numbers/rent/', {
        country_iso: 'US',
        phone_number_prefix: '212',
        campaign_type: 'VOICE_BROADCAST',
      })
      expect(http.post).toHaveBeenNthCalledWith(2, '/v1/numbers/rent/', {
        country_iso: 'US',
        phone_number_prefix: undefined,
        campaign_type: 'VOICE_BROADCAST',
      })
      expect(result.phone_number).toBe('+12025550147')
    })

    it('surfaces a 502 when the national retry also fails, retrying only once', async () => {
      http.post
        .mockRejectedValueOnce(
          createAxiosError(
            {
              data: {
                error:
                  'We are currently unable to offer your requested numbers',
              },
            },
            400,
          ),
        )
        .mockRejectedValueOnce(createAxiosError({ detail: 'boom' }, 500))

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '212' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(2)
    })

    it('does not retry on a different 400 (a genuine bad request)', async () => {
      http.post.mockRejectedValue(
        createAxiosError({ data: { error: 'Invalid country_iso' } }, 400),
      )

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '212' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    // 2026-12-25, ENG-12020: CallHub refused the rental for lack of account
    // credit. It is a permanent low_credit failure and must not be retried,
    // because a second rent could be a second recurring charge.
    it('classifies a low-credit rental refusal without retrying', async () => {
      http.post.mockRejectedValue(
        createAxiosError(
          {
            data: {
              error:
                'Error: You do not have enough credits to buy this number.',
            },
          },
          400,
        ),
      )

      const attempt = service.rentNumber({
        countryIso: 'US',
        areaCodePrefix: '512',
      })

      await expect(attempt).rejects.toBeInstanceOf(CallhubPermanentError)
      await expect(attempt).rejects.toMatchObject({
        callhubDetail: CALLHUB_LOW_CREDIT_DETAIL,
      })
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    // 2026-12-10, ENG-11880: CallHub answered the rental with its generic
    // "please try again" 400 (nested at data.data.error). It refused before
    // processing, so one retry is safe and returns the number the candidate
    // needs instead of a 502.
    it('retries once when CallHub rejects the rental as retryable', async () => {
      http.post
        .mockRejectedValueOnce(
          createAxiosError(
            {
              data: {
                error:
                  'Something went wrong, please try again. If problem persists, please contact support',
              },
            },
            400,
          ),
        )
        .mockResolvedValueOnce({
          phone_number: '+15125550143',
          region: 'TX',
          is_active: true,
        })

      const result = await service.rentNumber({
        countryIso: 'US',
        areaCodePrefix: '512',
      })

      expect(http.post).toHaveBeenCalledTimes(2)
      expect(http.post).toHaveBeenNthCalledWith(2, '/v1/numbers/rent/', {
        country_iso: 'US',
        phone_number_prefix: '512',
        campaign_type: 'VOICE_BROADCAST',
      })
      expect(result.phone_number).toBe('+15125550143')
    })

    // The generic "try again" 400 is a catch-all, so it does not prove CallHub
    // refused the rental before processing it. If a number appeared after the
    // failed POST, a second POST would rent and bill a second number (review
    // finding, 2026-12-11).
    it('does not repeat the rental when the failed POST appears to have rented a number', async () => {
      http.get
        .mockResolvedValueOnce(rentedPage([]))
        .mockResolvedValueOnce(
          rentedPage([{ phone_number: '+15125550143', is_active: true }]),
        )
      http.post.mockRejectedValueOnce(
        createAxiosError(
          { data: { error: 'Something went wrong, please try again.' } },
          400,
        ),
      )

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    it('does not repeat the rental when the rented numbers cannot be read', async () => {
      http.get.mockRejectedValue(createAxiosError({ detail: 'boom' }, 500))
      http.post.mockRejectedValueOnce(
        createAxiosError(
          { data: { error: 'Something went wrong, please try again.' } },
          400,
        ),
      )

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    it('does not repeat the rental when the rented numbers cannot be read after the failure', async () => {
      http.get
        .mockResolvedValueOnce(rentedPage([]))
        .mockRejectedValueOnce(createAxiosError({ detail: 'boom' }, 500))
      http.post.mockRejectedValueOnce(
        createAxiosError(
          { data: { error: 'Something went wrong, please try again.' } },
          400,
        ),
      )

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    it('does not repeat the rental when the rented-number list is truncated', async () => {
      // Every campaign shares the account, so it can hold more numbers than the
      // page returns; a truncated page can hide the rental the failed POST made.
      http.get.mockResolvedValue({
        count: 1001,
        next: 'https://api.callhub.io/v1/numbers/rented_calling_numbers/?page=2',
        previous: null,
        results: [{ phone_number: '+15125550143', is_active: true }],
      })
      http.post.mockRejectedValueOnce(
        createAxiosError(
          { data: { error: 'Something went wrong, please try again.' } },
          400,
        ),
      )

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    it('surfaces a 502 when the retryable rejection repeats, retrying only once', async () => {
      http.post.mockRejectedValue(
        createAxiosError(
          { data: { error: 'Something went wrong, please try again.' } },
          400,
        ),
      )

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(2)
    })

    it('does not retry a 5xx on the rental POST, which may have rented a number', async () => {
      http.post.mockRejectedValue(createAxiosError({ detail: 'boom' }, 500))

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    // A 408 says only that we stopped waiting, not that CallHub refused the
    // rental before processing it — a second POST could rent and bill a second
    // number (Cursor Bugbot finding, 2026-12-10).
    it('does not retry a 408 timeout on the rental POST, which may have rented a number', async () => {
      http.post.mockRejectedValue(createAxiosError({ detail: 'timeout' }, 408))

      await expect(
        service.rentNumber({ countryIso: 'US', areaCodePrefix: '512' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })

    it('surfaces a national (no-prefix) rental failure without retrying', async () => {
      http.post.mockRejectedValue(
        createAxiosError(
          {
            data: {
              error: 'We are currently unable to offer your requested numbers',
            },
          },
          400,
        ),
      )

      await expect(
        service.rentNumber({ countryIso: 'US' }),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(http.post).toHaveBeenCalledTimes(1)
    })
  })

  describe('listRentedNumbers', () => {
    it('returns the results from the paged envelope', async () => {
      http.get.mockResolvedValue({
        count: 1,
        next: null,
        previous: null,
        results: [{ phone_number: '+15125550143', is_active: true }],
      })

      const result = await service.listRentedNumbers()

      expect(http.get).toHaveBeenCalledWith(
        '/v1/numbers/rented_calling_numbers/',
        {
          params: { page_size: 1000 },
        },
      )
      expect(result).toHaveLength(1)
      expect(result[0]?.phone_number).toBe('+15125550143')
    })

    it('maps a CallHub failure to a 502', async () => {
      http.get.mockRejectedValue(createAxiosError({ detail: 'throttled' }, 429))

      await expect(service.listRentedNumbers()).rejects.toBeInstanceOf(
        BadGatewayException,
      )
    })
  })
})
