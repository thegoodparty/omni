import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
  type ArgumentsHost,
} from '@nestjs/common'
import type { HttpAdapterHost } from '@nestjs/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import {
  ElectionReadShedException,
  SERVICE_READ_RETRY_AFTER_SECONDS,
} from '@/elections/interceptors/serviceReadConcurrency.interceptor'
import {
  WebhookRedeliveryRequestedException,
  WEBHOOK_REDELIVERY_RETRY_AFTER_SECONDS,
} from './webhookRedelivery.exception'
import { HttpExceptionFilter } from './http-exception.filter'

// The reply the filter writes into. Only the pieces `HttpExceptionFilter` and
// `BaseExceptionFilter` touch are modelled: the header map, the status setter
// and the send that finishes the reply.
const makeHost = () => {
  const headers: Record<string, string> = {}
  const sent: { code?: number; body?: unknown } = {}
  const reply = {
    header: (name: string, value: string) => {
      headers[name.toLowerCase()] = value
      return reply
    },
    status: (code: number) => {
      sent.code = code
      return reply
    },
    send: (body?: unknown) => {
      sent.body = body
      return reply
    },
  }
  const host = {
    getType: () => 'http',
    // Nest's `BaseExceptionFilter` reaches the reply through the host argument
    // list, not through `switchToHttp()`: [request, response] for an http call.
    getArgByIndex: (index: number) =>
      index === 1 ? reply : { url: '/v1/payments/events', method: 'POST' },
    switchToHttp: () => ({
      getResponse: () => reply,
      getRequest: () => ({ url: '/v1/payments/events', method: 'POST' }),
      getNext: () => undefined,
    }),
  } as unknown as ArgumentsHost
  // `BaseExceptionFilter` writes a non-HttpException through the adapter rather
  // than the reply: this is the only adapter method that path uses.
  const adapterHost = {
    httpAdapter: {
      isHeadersSent: () => false,
      reply: (response: typeof reply, body: unknown, code: number) => {
        response.status(code).send(body)
      },
    },
  } as unknown as HttpAdapterHost
  return { host, adapterHost, headers, sent }
}

const makeFilter = () => {
  const logger = createMockLogger()
  const { host, adapterHost, headers, sent } = makeHost()
  const filter = new HttpExceptionFilter(logger, adapterHost)
  return { filter, logger, host, headers, sent }
}

describe('HttpExceptionFilter retry hints', () => {
  // `BaseExceptionFilter` logs every non-HttpException itself; the test asserts
  // on `HttpExceptionFilter`'s own logger, so keep that one out of the output.
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  })
  // ENG-11887. The Stripe webhook's hold guard rethrows on purpose so Stripe
  // redelivers. Without the hint the reply is an ordinary 500 to the route
  // alert, which counts one server error as a fault and pages per replay of the
  // same stranded checkout session.
  it('marks a requested webhook redelivery with Retry-After and still answers 500', () => {
    const { filter, host, headers, sent } = makeFilter()

    filter.catch(
      new WebhookRedeliveryRequestedException('hold not yet authorized', 60),
      host,
    )

    expect(headers['retry-after']).toBe('60')
    // Still a server error: the sender has to retry, and a 2xx would ack work
    // that was never done.
    expect(sent.code).toBe(500)
  })

  it('defaults the webhook hint to the class constant', () => {
    const { filter, host, headers } = makeFilter()

    filter.catch(new WebhookRedeliveryRequestedException('retry me'), host)

    expect(headers['retry-after']).toBe(
      String(WEBHOOK_REDELIVERY_RETRY_AFTER_SECONDS),
    )
  })

  it('keeps the read shed mark, and keeps it out of the error log', () => {
    const { filter, logger, host, headers, sent } = makeFilter()

    filter.catch(new ElectionReadShedException(), host)

    expect(headers['retry-after']).toBe(
      String(SERVICE_READ_RETRY_AFTER_SECONDS),
    )
    expect(sent.code).toBe(503)
    expect(logger.error).not.toHaveBeenCalled()
  })

  // The mark is the whole exemption from the route alerts, so it must not
  // spread: a fault answers a status, never a retry hint.
  it('writes no Retry-After for a plain 500 or an HttpException', () => {
    const plain = makeFilter()
    plain.filter.catch(new Error('database is on fire'), plain.host)

    const thrown = makeFilter()
    thrown.filter.catch(new BadRequestException('bad payload'), thrown.host)
    thrown.filter.catch(
      new ServiceUnavailableException('vendor down'),
      thrown.host,
    )

    expect(plain.headers['retry-after']).toBeUndefined()
    expect(plain.sent.code).toBe(500)
    expect(thrown.headers['retry-after']).toBeUndefined()
    expect(thrown.sent.code).toBe(503)
  })

  it('still logs a webhook redelivery once, unlike a shed refusal', () => {
    const { filter, logger, host } = makeFilter()

    filter.catch(new WebhookRedeliveryRequestedException('retry me'), host)

    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})
