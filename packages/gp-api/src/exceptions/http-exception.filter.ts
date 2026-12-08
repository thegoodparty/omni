import { ArgumentsHost, Catch, HttpException } from '@nestjs/common'
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core'
import type { FastifyReply } from 'fastify'
import { PinoLogger } from 'nestjs-pino'
import { ElectionReadShedException } from '@/elections/interceptors/serviceReadConcurrency.interceptor'

@Catch()
export class HttpExceptionFilter extends BaseExceptionFilter {
  constructor(
    private readonly logger: PinoLogger,
    httpAdapterHost: HttpAdapterHost,
  ) {
    super(httpAdapterHost.httpAdapter)
    this.logger.setContext(HttpExceptionFilter.name)
  }

  catch(exception: Error, host: ArgumentsHost) {
    const statusCode =
      exception instanceof HttpException ? exception.getStatus() : 500

    // A shed refusal is expected behaviour under load, and the cap already
    // logged one warn line for it with the reason and the retry hint. A stack
    // trace per refused read is the biggest cost a refusal still carries, and a
    // crawl wave produces thousands of them (ENG-11826), so this one is not
    // logged again.
    if (!(exception instanceof ElectionReadShedException))
      this.logger.error({ statusCode, err: exception }, 'Exception detected')

    // A refused machine read carries its own retry hint, and has to answer it
    // on EVERY reply that rethrows it. A duplicate that joined a refused read
    // through the read cache ends up here without ever seeing the cap, so the
    // header cannot be set where the refusal is raised (ENG-11826).
    if (exception instanceof ElectionReadShedException)
      host
        .switchToHttp()
        .getResponse<FastifyReply>()
        .header('Retry-After', String(exception.retryAfterSeconds))

    super.catch(exception, host)
  }
}
