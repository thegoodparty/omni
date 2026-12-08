import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Observable, finalize, from, switchMap } from 'rxjs'
import { IncomingRequest } from '@/authentication/authentication.types'

export const SERVICE_READ_MAX_IN_FLIGHT = 30
// A lost read has to be refused quickly, not held until the caller gives up.
// One second rides out the handover when a heavy read frees its slot and is
// short enough that the answer is still worth sending. See the class comment.
export const SERVICE_READ_MAX_WAIT_MS = 1_000
// Two slots' worth of parked requests. Every one of them is a socket and a
// timer the process still carries, so the waiting room has to be bounded: an
// unbounded one is what turned the cap into the 2026-12-01 outage.
export const SERVICE_READ_MAX_QUEUED = 2 * SERVICE_READ_MAX_IN_FLIGHT
// Long enough for a saturated task to drain its waiting room, short enough that
// a crawled page re-renders on the crawl's next pass.
export const SERVICE_READ_RETRY_AFTER_SECONDS = 10
// The refusal's own words. Named once because the response body, the log line
// and the query an operator greps after a shed all have to agree (ENG-11826).
export const ELECTION_READ_BUSY_MESSAGE = 'Election data is busy'

/**
 * A machine read refused by the cap. The retry hint travels on the exception
 * rather than on the reply, because more than one request can receive this
 * error: `ElectionReadCacheInterceptor` collapses identical reads in flight
 * onto one downstream call, so a duplicate that joined a refused read rethrows
 * it, and only a handler that sees the exception can answer its own caller
 * (`HttpExceptionFilter` writes `Retry-After` from here).
 */
export class ElectionReadShedException extends ServiceUnavailableException {
  constructor(readonly retryAfterSeconds = SERVICE_READ_RETRY_AFTER_SECONDS) {
    super(ELECTION_READ_BUSY_MESSAGE)
  }
}

/**
 * Caps how many machine-caller reads (gp-marketing's crawl) run against
 * election-db at once, per process, across every route that applies it. The pool has 50 connections and fails a
 * request that waits more than 5s for one, so a burst from this one caller
 * used to take every connection and fail its own tail with P2024 while
 * leaving nothing for the health probe or user-facing reads. Excess reads wait
 * here instead, briefly, and the 20 connections the cap leaves free stay
 * available to everyone else. Human callers are not gated.
 *
 * A REFUSAL MUST BE CHEAP OR THE CAP BECOMES THE LOAD (ENG-11826, prod
 * 2026-12-01). The cap bounds how many reads run; it cannot bound how many
 * requests the process is carrying unless the waiting room is bounded too. That
 * day a 10-25x crawl wave (2,000 to 16,000-50,000 requests a minute) filled the
 * 30 slots, every excess request parked here for the full 30 seconds the old
 * wait allowed, the event loop starved under the parked requests, the 5-second
 * health probe timed out, ECS replaced 21 tasks — each starting with an empty
 * read cache — and gp-api shed 5,072 reads across 12 routes for about two
 * minutes. So the waiting room is bounded at SERVICE_READ_MAX_QUEUED, nothing
 * waits longer than SERVICE_READ_MAX_WAIT_MS, and a refusal is immediate and
 * tells the caller when to come back. A request that is going to be refused
 * must cost less than the read it replaces.
 */
@Injectable()
export class ServiceReadConcurrencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ServiceReadConcurrencyInterceptor.name)
  // Static so every controller that applies this interceptor draws on the same
  // per-process budget: Nest builds one instance per host module, and the cap
  // protects one pool.
  private static inFlight = 0
  private static readonly waiters: Array<() => void> = []

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<IncomingRequest>()
    if (!req.serviceReader && !req.m2mToken) return next.handle()

    return from(this.acquire()).pipe(
      switchMap(() => next.handle().pipe(finalize(() => this.release()))),
    )
  }

  private acquire(): Promise<void> {
    if (
      ServiceReadConcurrencyInterceptor.inFlight < SERVICE_READ_MAX_IN_FLIGHT
    ) {
      ServiceReadConcurrencyInterceptor.inFlight++
      return Promise.resolve()
    }
    if (
      ServiceReadConcurrencyInterceptor.waiters.length >=
      SERVICE_READ_MAX_QUEUED
    ) {
      // Refused without waiting: the caller is already late, and parking it
      // here is what the incident is made of.
      return Promise.reject(
        this.refuse('every read slot and the waiting room are taken'),
      )
    }
    return new Promise<void>((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        const index = ServiceReadConcurrencyInterceptor.waiters.indexOf(grant)
        if (index >= 0)
          ServiceReadConcurrencyInterceptor.waiters.splice(index, 1)
        reject(
          this.refuse(
            `no election-db read slot in ${SERVICE_READ_MAX_WAIT_MS}ms`,
          ),
        )
      }, SERVICE_READ_MAX_WAIT_MS)
      ServiceReadConcurrencyInterceptor.waiters.push(grant)
    })
  }

  /** The one place a machine read is turned away, so the answer, the retry
   * hint and the log line cannot drift apart. */
  private refuse(detail: string): ElectionReadShedException {
    const exception = new ElectionReadShedException()
    // This is the only line a refusal writes now that `HttpExceptionFilter`
    // skips its error log for this exception, so it has to carry what a shed is
    // looked up by: the message, the status and the retry hint. The analysis's
    // post-deploy checks grep Loki for "Election data is busy" and statusCode,
    // not for words invented here, and they return zero without both.
    this.logger.warn(
      {
        statusCode: exception.getStatus(),
        exception: { message: ELECTION_READ_BUSY_MESSAGE },
        retryAfterSeconds: exception.retryAfterSeconds,
      },
      `Machine read refused: ${detail}; retry after ${SERVICE_READ_RETRY_AFTER_SECONDS}s.`,
    )
    return exception
  }

  private release(): void {
    const next = ServiceReadConcurrencyInterceptor.waiters.shift()
    if (next) {
      next()
      return
    }
    ServiceReadConcurrencyInterceptor.inFlight--
  }
}
