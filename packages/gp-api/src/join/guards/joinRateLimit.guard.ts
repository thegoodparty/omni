import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'

/**
 * In-memory per-IP token bucket for the public `GET /v1/join` lookup.
 *
 * The route is unauthenticated by design (a logged-out visitor picks the office
 * they sign up with), and for an office that is open it reads the office's
 * owner flag — a metered Amplitude call on a deployment key every other
 * gated route shares. A scripted loop on one valid slug could drain that budget
 * and make the flag read fail closed API-wide, so the endpoint gets the same
 * cheap stopgap its public siblings carry (`SubscribeRateLimitGuard`,
 * `BriefingsPdfRateLimitGuard`).
 *
 * Budget is looser than subscribe's: this is a page load, not a one-off write,
 * and one visitor legitimately repeats it across the sign-up, done and resident
 * pages. The per-slug result cache in `JoinService` absorbs most of that, so
 * this guard only has to stop a loop.
 *
 * The limit is per process and therefore per replica: the map is not shared
 * across gp-api instances, and `request.ip` is only the real client when
 * fastify runs with `trustProxy` so the upstream load balancer's
 * `X-Forwarded-For` is honoured. The real answer is an edge (WAF) rate limit;
 * this guard is the stopgap until that lands.
 */
@Injectable()
export class JoinRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(JoinRateLimitGuard.name)

  private readonly capacity = 20
  private readonly refillPerMs = 20 / 60_000

  // Memory bound, same strategy as the sibling guards: sweep idle, refilled
  // buckets opportunistically and hard-evict the oldest once past the cap, so
  // a caller rotating IPs cannot grow `buckets` without limit.
  private static readonly MAX_BUCKETS = 10_000
  private static readonly IDLE_TTL_MS = 5 * 60_000
  private static readonly SWEEP_INTERVAL_MS = 60_000
  private static readonly FORCED_EVICTION_FRACTION = 0.1

  private readonly buckets = new Map<
    string,
    { tokens: number; lastRefillMs: number }
  >()
  private lastSweepMs = 0

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<FastifyRequest>()
    const ip = (req.ip ?? 'unknown').toString()
    const now = Date.now()

    this.maybeSweep(now)

    const bucket = this.buckets.get(ip) ?? {
      tokens: this.capacity,
      lastRefillMs: now,
    }

    bucket.tokens = Math.min(
      this.capacity,
      bucket.tokens + (now - bucket.lastRefillMs) * this.refillPerMs,
    )
    bucket.lastRefillMs = now

    if (bucket.tokens < 1) {
      this.logger.warn(
        `Rate limit hit on GET /v1/join from ${ip}; refusing further lookups until refill.`,
      )
      this.buckets.set(ip, bucket)
      throw new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS)
    }

    bucket.tokens -= 1
    this.buckets.set(ip, bucket)
    return true
  }

  private maybeSweep(now: number): void {
    if (now - this.lastSweepMs >= JoinRateLimitGuard.SWEEP_INTERVAL_MS) {
      this.lastSweepMs = now
      this.sweepIdleBuckets(now)
    }
    if (this.buckets.size > JoinRateLimitGuard.MAX_BUCKETS) {
      this.forceEvictOldest()
    }
  }

  private sweepIdleBuckets(now: number): void {
    for (const [ip, bucket] of this.buckets) {
      if (now - bucket.lastRefillMs >= JoinRateLimitGuard.IDLE_TTL_MS) {
        this.buckets.delete(ip)
      }
    }
  }

  private forceEvictOldest(): void {
    const target = Math.floor(
      JoinRateLimitGuard.MAX_BUCKETS *
        JoinRateLimitGuard.FORCED_EVICTION_FRACTION,
    )
    const sorted = [...this.buckets.entries()].sort(
      (a, b) => a[1].lastRefillMs - b[1].lastRefillMs,
    )
    for (const [key] of sorted.slice(0, target)) {
      this.buckets.delete(key)
    }
    this.logger.warn(
      `Join rate-limit cap hit: evicted ${target} oldest buckets (size now ${this.buckets.size}). ` +
        `Review access logs for IP rotation.`,
    )
  }
}
