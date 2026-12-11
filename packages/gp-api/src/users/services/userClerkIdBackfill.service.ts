import type { ClerkClient } from '@clerk/backend'
import { Inject, Injectable } from '@nestjs/common'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'
import { clerkThrottle } from '@/vendors/clerk/util/clerkThrottle.util'
import type { JobRun } from '@/jobs/jobs.registry'
import { isTestUser } from '../util/users.util'

// The domains a mistyped address most often lands on. A transposition or a
// doubled final letter moves a real provider into one of these: `gmail.con`,
// `gmail.comm`, `icloud.con`. None of them resolves in DNS, so no address on
// one can ever receive a Clerk sign-in code.
//
// The job classifies with this list rather than a live DNS lookup on purpose.
// A job that resolves MX records would make its own result depend on when it
// ran and what the resolver said, so the same dispatch could mint on Tuesday
// what it skipped on Monday. A fixed list is reproducible, reviewable, and
// cannot be steered by whoever squats the domain this week.
const UNRESOLVABLE_DOMAIN_SHAPE =
  /@(?:gmail|yahoo|hotmail|outlook|icloud|msn|aol|live|me|mac|proton|protonmail|comcast|att|verizon|sbcglobal)\.(?:con|cok|copm|cim|co|cm|coml|comm|comt|come|coma|comf|como|comc|cos|clom|vom|xom|ocm|com\.|comj|coml|xom|netl|ner|nat|orf|orh|orgs|ogr|ilcom|cncom|comcom|coom|ccom)$/i

export type ClerkIdBackfillCohort = 'unresolvable' | 'all'

export type ClerkIdBackfillMode = 'count' | 'mint'

export type ClerkIdBackfillPayload = {
  mode: ClerkIdBackfillMode
  cohort: ClerkIdBackfillCohort
  limit: number
  lock: boolean
}

type Candidate = {
  id: number
  email: string
  firstName: string | null
  lastName: string | null
}

type BackfillOutcome = {
  userId: number
  email: string
  result: 'bound-existing' | 'created' | 'created-locked' | 'skipped' | 'failed'
  clerkId?: string
  reason?: string
}

/**
 * Gives every user without a Clerk identity one, so `User.clerkId` can become
 * NOT NULL.
 *
 * Two ways a user ends up here: production rows from before the Clerk
 * migration, and any row whose Clerk counterpart was deleted while gp-api was
 * never told (there is no Clerk webhook, so that pairing can drift). The job
 * is resumable and idempotent because every write is conditioned on
 * `clerk_id IS NULL` and every Clerk create resolves by email before it
 * creates anything, so a retry, a re-dispatch, and a dead-letter replay all
 * converge on the same result.
 */
@Injectable()
export class UserClerkIdBackfillService extends createPrismaBase(MODELS.User) {
  constructor(
    @Inject(CLERK_CLIENT_PROVIDER_TOKEN)
    private readonly clerkClient: ClerkClient,
  ) {
    super()
  }

  /**
   * The job's worker. Counts without writing when `mode` is `count`, and
   * otherwise mints, binds and reports one summary line.
   *
   * `lock` is not optional-in-practice for the unresolvable cohort: an
   * identity minted on a domain that cannot receive its sign-in code is a
   * credential nobody can redeem, and locking it says so in Clerk rather than
   * leaving a live address that a future domain owner could claim. The check
   * below refuses the combination outright so an operator cannot dispatch it
   * by accident.
   */
  async runBackfill(job: JobRun<ClerkIdBackfillPayload>): Promise<void> {
    const { mode, cohort, limit, lock } = job.data

    if (mode === 'mint' && cohort === 'unresolvable' && !lock) {
      throw new Error(
        'Refusing to mint on unresolvable domains without lock: an identity ' +
          'on a domain that cannot receive mail is only safe while locked.',
      )
    }

    const candidates = await this.findCandidates(cohort, limit)

    if (mode === 'count') {
      const unresolvable = candidates.filter((candidate) =>
        UNRESOLVABLE_DOMAIN_SHAPE.test(candidate.email),
      )
      this.logger.info(
        {
          mode,
          cohort,
          limit,
          wouldTouch: candidates.length,
          unresolvable: unresolvable.length,
          lock,
        },
        '[ClerkIdBackfill] count',
      )
      return
    }

    const outcomes: BackfillOutcome[] = []

    for (const candidate of candidates) {
      job.signal?.throwIfAborted()
      outcomes.push(await this.backfillOne(candidate, lock))
    }

    const byResult = outcomes.reduce<Record<string, number>>((tally, o) => {
      tally[o.result] = (tally[o.result] ?? 0) + 1
      return tally
    }, {})
    const failures = outcomes.filter((o) => o.result === 'failed')

    for (const outcome of outcomes) {
      this.logger.info(outcome, '[ClerkIdBackfill] user')
    }
    this.logger.info(
      { mode, cohort, lock, attempted: outcomes.length, ...byResult },
      '[ClerkIdBackfill] summary',
    )

    if (failures.length > 0) {
      // Fails the job so it retries from wherever it stopped. The next attempt
      // re-reads `clerk_id IS NULL`, so the rows that already bound are gone
      // from the scope and only the remainder is retried.
      throw new Error(
        `[ClerkIdBackfill] ${failures.length} user(s) failed; see the log lines`,
      )
    }
  }

  /**
   * The users this dispatch covers. Rows are ordered by id so a `limit` takes
   * a stable prefix: a retry after a timeout resumes on the users a previous
   * attempt did not reach, rather than re-scanning a shuffled page.
   *
   * Test-domain and QA-fixture rows are excluded. They are deleted on an
   * hourly schedule by the test-user sweep, so binding them would race a
   * delete that is meant to win.
   */
  private async findCandidates(
    cohort: ClerkIdBackfillCohort,
    limit: number,
  ): Promise<Candidate[]> {
    const rows = await this.model.findMany({
      where: {
        clerkId: null,
        NOT: [
          { email: { endsWith: '@test.goodparty.org' } },
          { email: { startsWith: 'qa-' } },
        ],
      },
      select: { id: true, email: true, firstName: true, lastName: true },
      orderBy: { id: 'asc' },
      take: cohort === 'all' ? limit : undefined,
    })

    const candidates = rows.filter((row) => !isTestUser({ email: row.email }))

    if (cohort === 'all') return candidates

    return candidates
      .filter((row) => UNRESOLVABLE_DOMAIN_SHAPE.test(row.email))
      .slice(0, limit)
  }

  /**
   * Binds one user to a Clerk identity, creating the identity only when none
   * exists for that address.
   *
   * The identity is looked up first because a user can already have one while
   * the row still says otherwise: that is exactly the drift the missing
   * webhook causes. Creating a second identity for the address would be
   * rejected by Clerk anyway (`form_identifier_exists`), and treating that as
   * a failure would make the job unable to finish for a user it could have
   * simply bound.
   */
  private async backfillOne(
    candidate: Candidate,
    lock: boolean,
  ): Promise<BackfillOutcome> {
    const email = candidate.email.trim().toLowerCase()

    try {
      const existing = await clerkThrottle(() =>
        this.clerkClient.users.getUserList({ emailAddress: [email], limit: 1 }),
      )
      const found = existing.data[0]

      if (found) {
        const bound = await this.bind(candidate.id, found.id)
        return {
          userId: candidate.id,
          email,
          result: bound ? 'bound-existing' : 'skipped',
          clerkId: found.id,
          ...(bound ? {} : { reason: 'clerk_id was already set' }),
        }
      }

      const created = await this.createIdentity(candidate, email)

      if (!created) {
        return {
          userId: candidate.id,
          email,
          result: 'skipped',
          reason: 'clerk_id was already set',
        }
      }

      if (lock) {
        await clerkThrottle(() => this.clerkClient.users.lockUser(created))
      }

      return {
        userId: candidate.id,
        email,
        result: lock ? 'created-locked' : 'created',
        clerkId: created,
      }
    } catch (err) {
      // One user's failure must not abandon the rest of the run: the summary
      // fails the job at the end, which is what pages someone.
      return {
        userId: candidate.id,
        email,
        result: 'failed',
        reason: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * Creates the Clerk identity and binds it, in that order, returning the
   * Clerk id, or null when a concurrent writer claimed the row first.
   *
   * `skipPasswordRequirement` is what lets an instance that offers passwords
   * mint an identity without one: these users never had a Clerk password, and
   * setting one here would be inventing a credential. The address is created
   * verified, which is why `lock` exists.
   */
  private async createIdentity(
    candidate: Candidate,
    email: string,
  ): Promise<string | null> {
    const created = await clerkThrottle(() =>
      this.clerkClient.users.createUser({
        emailAddress: [email],
        firstName: candidate.firstName ?? undefined,
        lastName: candidate.lastName ?? undefined,
        skipPasswordRequirement: true,
      }),
    )

    const bound = await this.bind(candidate.id, created.id)

    return bound ? created.id : null
  }

  /**
   * Writes the Clerk id onto the row, but only while it is still null. A user
   * who signs in for real during the run is already bound by
   * `findOrProvisionByClerk`, and this must not overwrite that with an
   * identity the backfill just minted.
   */
  private async bind(userId: number, clerkId: string): Promise<boolean> {
    const { count } = await this.model.updateMany({
      where: { id: userId, clerkId: null },
      data: { clerkId },
    })

    return count > 0
  }
}

export const UNRESOLVABLE_DOMAIN_SHAPE_FOR_TEST = UNRESOLVABLE_DOMAIN_SHAPE
