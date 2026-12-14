import { Injectable } from '@nestjs/common'
import { isAxiosError } from 'axios'
import { PinoLogger } from 'nestjs-pino'
import { sleep } from '@/shared/util/sleep.util'
import {
  CALLHUB_VB_CAMPAIGN_TYPE,
  CallhubRentedNumber,
  CallhubRentedNumberSchema,
  RentedNumbersPageSchema,
} from '../schemas/callhubNumber.schema'
import {
  CallhubErrorHandlingService,
  isRecoverableCallhubError,
} from './callhubErrorHandling.service'
import { CallhubHttpService } from './callhubHttp.service'

const RENT_PATH = '/v1/numbers/rent/'
const RENTED_LIST_PATH = '/v1/numbers/rented_calling_numbers/'
const RENTED_LIST_PAGE_SIZE = 1000

// The baseline read only sharpens a rare retry, so it must never be why a
// rental is slow: a short timeout and none of the shared 429/5xx backoff.
const RENTED_LIST_SNAPSHOT_TIMEOUT_MS = 2500

// A rental is a recurring charge, so the one retry is only for a request
// CallHub refused before processing it (isRecoverableCallhubError) that the
// rented-number list also shows it did not rent. 500 ms absorbs a vendor blip
// without holding the request long.
const RENT_RETRY_BACKOFF_MS = 500

// CallHub returns HTTP 400 { data: { error: "We are currently unable to offer
// your requested numbers" } } when it has no number for the requested area-code
// prefix — it does NOT silently substitute a national number. Matching this
// specific message (any other 400 is a genuine bad request that must still
// fail) lets rentNumber retry without the prefix for a national number.
const NO_INVENTORY_FOR_PREFIX = 'unable to offer your requested numbers'

interface CallhubRentErrorBody {
  data?: { error?: string }
}

const isNoInventoryForPrefix = (error: unknown): boolean =>
  isAxiosError<CallhubRentErrorBody>(error) &&
  (error.response?.data?.data?.error
    ?.toLowerCase()
    .includes(NO_INVENTORY_FOR_PREFIX) ??
    false)

interface RentNumberParams {
  countryIso: string
  // 3-digit area code to prefer; if CallHub has no number for it, rentNumber
  // retries without the prefix for a national number rather than failing.
  areaCodePrefix?: string
}

// Voice-broadcast caller-ID number rental/lookup. A rental carries a recurring
// charge, so callers rent once per candidate and reuse the number.
@Injectable()
export class CallhubNumbersService {
  constructor(
    private readonly logger: PinoLogger,
    private readonly http: CallhubHttpService,
    private readonly errorHandling: CallhubErrorHandlingService,
  ) {
    this.logger.setContext(CallhubNumbersService.name)
  }

  async rentNumber(params: RentNumberParams): Promise<CallhubRentedNumber> {
    try {
      return await this.rentWithOneRetry(params)
    } catch (error) {
      // No inventory for the requested area code: retry once without the prefix
      // for a national number. The recursion terminates because the retry has
      // no prefix, so a failing national rental surfaces here as a 502.
      if (params.areaCodePrefix && isNoInventoryForPrefix(error)) {
        this.logger.warn(
          { areaCodePrefix: params.areaCodePrefix },
          `CallHub had no inventory for area code ${params.areaCodePrefix}; renting a national number instead`,
        )
        return this.rentNumber({ countryIso: params.countryIso })
      }
      return this.errorHandling.handleApiError({
        error,
        logger: this.logger,
        customMessage: 'CallHub number rental failed',
      })
    }
  }

  // CallHub's generic "please try again" 400 is a catch-all, so its text does
  // not prove CallHub refused the rental before processing it. One retry still
  // turns a vendor blip into the callback number the candidate needs
  // (ENG-11880, 2026-12-10), but only when the account's rented numbers show
  // the failed POST added none: a second rental is a second recurring charge
  // (review finding, 2026-12-11). 5xx, 408 timeouts and network failures are
  // never retried here — the rental may have executed.
  private async rentWithOneRetry(
    params: RentNumberParams,
  ): Promise<CallhubRentedNumber> {
    // Read BEFORE the POST so a number the failed call already rented shows up
    // as new after it.
    const rentedBefore = await this.rentedNumberSnapshot()

    try {
      return await this.postRent(params)
    } catch (error) {
      if (!isRecoverableCallhubError(error)) throw error
      const rentedAfter = await this.rentedNumberSnapshot()
      // A read that proves nothing (unreadable or truncated) has already logged
      // why; a list that gained a number is the case this guard exists for.
      const nothingRented =
        rentedBefore !== null &&
        rentedAfter !== null &&
        [...rentedAfter].every((phoneNumber) => rentedBefore.has(phoneNumber))
      if (!nothingRented) {
        this.logger.warn(
          { areaCodePrefix: params.areaCodePrefix },
          'CallHub rejected the number rental as retryable, but its rented-number list does not prove it rented nothing; not retrying',
        )
        throw error
      }
      this.logger.warn(
        { areaCodePrefix: params.areaCodePrefix },
        'CallHub rejected the number rental with a retryable error; retrying once',
      )
      await sleep(RENT_RETRY_BACKOFF_MS)
      return this.postRent(params)
    }
  }

  // The account's rented phone numbers, or null when the list cannot be read
  // in full. The caller reads null as "cannot prove the failed POST rented
  // nothing".
  private async rentedNumberSnapshot(): Promise<Set<string> | null> {
    try {
      const data = await this.http.get(
        RENTED_LIST_PATH,
        {
          params: { page_size: RENTED_LIST_PAGE_SIZE },
          timeout: RENTED_LIST_SNAPSHOT_TIMEOUT_MS,
        },
        { retry: false },
      )
      const page = RentedNumbersPageSchema.parse(data)
      // Every campaign shares this one CallHub account, so it can hold more
      // numbers than a single page returns. A truncated read can hide the very
      // rental the failed POST just made, so it proves nothing.
      if (page.next !== null || page.count > page.results.length) {
        this.logger.warn(
          { count: page.count, read: page.results.length },
          'CallHub rented-number list is truncated; a rental will not be retried',
        )
        return null
      }
      return new Set(page.results.map((number) => number.phone_number))
    } catch (error) {
      this.logger.warn(
        { err: error },
        'CallHub rented-number list unreadable; a rental will not be retried',
      )
      return null
    }
  }

  private async postRent(
    params: RentNumberParams,
  ): Promise<CallhubRentedNumber> {
    const data = await this.http.post(RENT_PATH, {
      country_iso: params.countryIso,
      phone_number_prefix: params.areaCodePrefix,
      campaign_type: CALLHUB_VB_CAMPAIGN_TYPE,
    })
    return CallhubRentedNumberSchema.parse(data)
  }

  async listRentedNumbers(): Promise<CallhubRentedNumber[]> {
    try {
      const data = await this.http.get(RENTED_LIST_PATH, {
        params: { page_size: RENTED_LIST_PAGE_SIZE },
      })
      return RentedNumbersPageSchema.parse(data).results
    } catch (error) {
      return this.errorHandling.handleApiError({
        error,
        logger: this.logger,
        customMessage: 'CallHub rented-number lookup failed',
      })
    }
  }

  // The raw page body, for the nightly drift probe to parse in enforce mode.
  // listRentedNumbers parses inside its own try, which turns a drifted body
  // into a 502 and hides the issue paths from the probe.
  async fetchRentedNumbersBodyForProbe(): Promise<unknown> {
    return this.http.get(RENTED_LIST_PATH, {
      params: { page_size: RENTED_LIST_PAGE_SIZE },
    })
  }
}
