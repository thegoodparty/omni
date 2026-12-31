import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common'

/**
 * In-memory per-user token bucket for `POST /v1/resident-join/match` and
 * `PUT /v1/resident-join/profile`, whose outside-the-office check is also a
 * warehouse read; both routes share one budget per account.
 *
 * The route is authenticated, but that is not a limit: anyone can self-sign-up
 * through `/join` and hold a resident seat on an office. Every call runs up to
 * two Databricks statements against the voter mart (the match statement and the
 * `findPeople` read-back) and holds the request open for up to 15s. Only a
 * `reject` records an answer, so a resident who never rejects — or a script
 * changing the profile between calls — can re-run it indefinitely. This guard
 * exists to bound that warehouse statement budget on a route an authenticated
 * resident can re-run, and it also caps how many times the existence answer in
 * `outcome` can be asked.
 *
 * Keyed by user id rather than IP: the abuse needs an account, not a network,
 * and a household or an office behind one IP must not share a budget. The
 * budget is sized for a resident who retries a slow read a few times while
 * onboarding:
 *   - capacity = 10 → up to 10 back-to-back reads for one account.
 *   - refillPerMs = 10/60_000 → sustained 10 reads / 60s.
 *
 * The limit is per process and therefore per replica: the map is not shared
 * across gp-api instances. The real answer is an edge (WAF) rate limit; this
 * guard is the stopgap until that lands, mirroring `BriefingsPdfRateLimitGuard`.
 *
 * Memory bound (same strategy as the sibling guards): the map could otherwise
 * grow with every account that ever matches, so we opportunistically sweep
 * idle, refilled buckets and hard-evict the oldest once `MAX_BUCKETS` is
 * exceeded.
 */
@Injectable()
export class ResidentMatchRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(ResidentMatchRateLimitGuard.name)

  private readonly capacity = 10
  private readonly refillPerMs = 10 / 60_000

  // Memory-bound tunables. See class docstring for the strategy.
  private static readonly MAX_BUCKETS = 10_000
  private static readonly IDLE_TTL_MS = 5 * 60_000 // 5 min
  private static readonly SWEEP_INTERVAL_MS = 60_000 // 1 min
  private static readonly FORCED_EVICTION_FRACTION = 0.1

  private readonly buckets = new Map<
    string,
    { tokens: number; lastRefillMs: number }
  >()
  private lastSweepMs = 0

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user?: { id?: number } }>()
    // No session is a 401 from SessionGuard, which runs before this; the
    // fallback keeps the guard from ever being the thing that lets a request
    // through unmetered.
    const key = String(req.user?.id ?? 'anonymous')
    const now = Date.now()

    // Housekeeping before the per-user work so transient spikes stay bounded.
    this.maybeSweep(now)

    const bucket = this.buckets.get(key) ?? {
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
        { userId: key },
        'Resident match rate limit hit; refusing further matches until refill',
      )
      this.buckets.set(key, bucket)
      throw new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS)
    }

    bucket.tokens -= 1
    this.buckets.set(key, bucket)
    return true
  }

  private maybeSweep(now: number): void {
    if (
      now - this.lastSweepMs >=
      ResidentMatchRateLimitGuard.SWEEP_INTERVAL_MS
    ) {
      this.lastSweepMs = now
      this.sweepIdleBuckets(now)
    }
    if (this.buckets.size > ResidentMatchRateLimitGuard.MAX_BUCKETS) {
      this.forceEvictOldest()
    }
  }

  private sweepIdleBuckets(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (
        now - bucket.lastRefillMs >=
        ResidentMatchRateLimitGuard.IDLE_TTL_MS
      ) {
        this.buckets.delete(key)
      }
    }
  }

  private forceEvictOldest(): void {
    const target = Math.floor(
      ResidentMatchRateLimitGuard.MAX_BUCKETS *
        ResidentMatchRateLimitGuard.FORCED_EVICTION_FRACTION,
    )
    const sorted = [...this.buckets.entries()].sort(
      (a, b) => a[1].lastRefillMs - b[1].lastRefillMs,
    )
    for (const [key] of sorted.slice(0, target)) {
      this.buckets.delete(key)
    }
    this.logger.warn(
      { evicted: target, size: this.buckets.size },
      'Resident match rate-limit cap hit; evicted the oldest buckets',
    )
  }
}
