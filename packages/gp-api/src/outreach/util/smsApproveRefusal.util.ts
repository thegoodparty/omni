import { BadRequestException } from '@nestjs/common'

export const AUTOMATED_REVIEW_APPROVER = 'automated-review'

export class SmsSendWindowClosedException extends BadRequestException {}

export class SmsPaymentNotSettledException extends BadRequestException {}

export class SmsReviewModelUnavailableError extends Error {
  constructor(cause: unknown) {
    super('SMS review model call failed', { cause })
    this.name = 'SmsReviewModelUnavailableError'
  }
}
