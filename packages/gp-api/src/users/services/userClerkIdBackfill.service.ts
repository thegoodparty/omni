import type { ClerkClient } from '@clerk/backend'
import { Inject, Injectable } from '@nestjs/common'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'
import { clerkThrottle } from '@/vendors/clerk/util/clerkThrottle.util'
import type { JobRun } from '@/jobs/jobs.registry'
import { isTestUser, TEST_USER_DOMAIN } from '../util/users.util'

// The TLDs a typo turns a real provider into: `gmail.con`, `gmail.comm`,
// `icloud.con`. Deliberately only the shapes a mistyped `.com` produces.
//
// `.co` and `.cm` are NOT here and must not be: both are real TLDs, Google
// owns gmail.co and gmail.cm, and mail to them delivers. Classifying those as
// unreachable would lock a person out of an account they can reach, which is
// the failure this job exists to avoid.
const UNRESOLVABLE_MISTYPED_TLD =
  /^(?:con|cok|copm|cim|coml|comm|comt|come|coma|comf|como|comc|cos|clom|vom|xom|ocm|comj|netl|ner|nat|orf|orh|orgs|ogr|ilcom|cncom|comcom|coom|ccom)$/i

// The providers worth testing a mistyped TLD against. A name that is not one
// of these has its own domain, and a bare typo there is a judgment call rather
// than a typo shape.
// Every delegated gTLD that begins with `com`, from IANA's root zone. A run-on
// rule keyed on a `com...` prefix would otherwise flag a real `live.community`
// or `example.company` mailbox, which is the lock-out direction. Seven names is
// cheap to keep exact, and the root zone changes rarely.
const REAL_COM_PREFIX_TLD = new Set([
  'com',
  'commbank',
  'community',
  'company',
  'compare',
  'computer',
  'comsec',
])

const MAJOR_EMAIL_PROVIDER =
  /^(?:gmail|yahoo|hotmail|outlook|icloud|msn|aol|live|me|mac|proton|protonmail|comcast|att|verizon|sbcglobal)$/i

/**
 * Whether a Clerk sign-in code sent to this address could never arrive.
 *
 * A trailing run-on is the typo that dominates the cohort: `gmail.coms`,
 * `gmail.comrainylois`, `gmail.combriankret`. Someone pasted the address and
 * kept typing, so the TLD is a real TLD and the *domain* is what is broken.
 * No fixed list can see that, which is why the build-time classifier consults
 * DNS and this only covers the shapes it can name.
 *
 * Errs toward `false`, because the two mistakes are not equal: a wrong `true`
 * locks somebody out of an account they can reach, while a wrong `false` mints
 * an unreachable identity unlocked and leaves it redeemable. Measured against
 * production's 157 rows this classifies 108 of the 144 unreachable addresses
 * with **zero** false positives; the other 36 are custom domains
 * (`lpsols.com`, `joshforwash.com`) and dead addresses no fixed list can know,
 * which is why the `count` run exists and its `wouldStayUnlocked` list is
 * checked by hand before a mint. Re-derive the number by running the classifier
 * over the cohort; never trust a figure written here.
 */
export const isUnresolvableDomain = (email: string): boolean => {
  const normalised = email.trim().toLowerCase()
  const at = normalised.lastIndexOf('@')
  if (at < 0) return false

  const [provider = '', ...rest] = normalised.slice(at + 1).split('.')
  const tld = rest.join('.')

  if (rest.length > 1) {
    // Only the LAST label can carry the typo. A known provider name sitting on
    // a real multi-label domain is not a typo: `live.unc.edu` and
    // `me.example.com` are real mailboxes, and flagging them locks a reachable
    // person out. The earlier version tested the provider name against the
    // whole suffix length, which got exactly those wrong.
    const lastLabel = normalised.slice(normalised.lastIndexOf('.') + 1)
    return (
      UNRESOLVABLE_MISTYPED_TLD.test(lastLabel) ||
      normalised.endsWith('.con') ||
      normalised.endsWith('.vom')
    )
  }

  if (UNRESOLVABLE_MISTYPED_TLD.test(tld)) return true

  // A run-on: someone kept typing after `.com`, so `gmail.coms` and
  // `gmail.comrainylois` are a real TLD with a broken domain. This is the
  // dominant typo in the cohort and a single label, which is why it needs its
  // own branch rather than the multi-label one above. Scoped to a known
  // provider under a `com...` tail that is not itself a delegated TLD, so
  // `example.museum` and `live.community` are never touched.
  return (
    MAJOR_EMAIL_PROVIDER.test(provider) &&
    tld.length > 3 &&
    tld.startsWith('com') &&
    !REAL_COM_PREFIX_TLD.has(tld)
  )
}

type ClerkIdentity = { id: string }

// Returned when an address exists in Clerk but nobody has verified it.
const UNVERIFIED = Symbol('unverified-clerk-identity')

type ClerkErrorShape = { status?: number; errors?: { code?: string }[] }

const isClerkErrorShape = (err: unknown): err is ClerkErrorShape =>
  typeof err === 'object' && err !== null

// Clerk answers a duplicate address with 422 `form_identifier_exists` (or 400
// `email_address_exists` on the older endpoint shape).
const isIdentifierExists = (err: unknown): boolean => {
  if (!isClerkErrorShape(err)) return false
  const { status, errors } = err
  return (
    (status === 422 || status === 400) &&
    Array.isArray(errors) &&
    errors.some(
      (e) =>
        e?.code === 'form_identifier_exists' ||
        e?.code === 'email_address_exists',
    )
  )
}

const clerkErrorCodes = (err: unknown): string[] => {
  if (!isClerkErrorShape(err) || !Array.isArray(err.errors)) return []
  return err.errors
    .map((e) => e?.code)
    .filter((code): code is string => typeof code === 'string' && code !== '')
}

// What the row-level log line records. `err.message` alone is the bare HTTP
// status text on every Clerk API error, so 99 different rows produced one
// identical reason on 2026-12-12 and the cause was invisible from the logs.
const describeError = (err: unknown): string => {
  const message = err instanceof Error ? err.message : String(err)
  const details = [
    isClerkErrorShape(err) && err.status !== undefined
      ? `status ${err.status}`
      : undefined,
    ...clerkErrorCodes(err),
  ].filter((detail): detail is string => detail !== undefined)
  return details.length > 0 ? `${message} (${details.join('; ')})` : message
}

/**
 * Whether Clerk's answer is final for this address, so that no retry can change
 * it.
 *
 * A 422 that is not the duplicate-address code is Clerk refusing the address
 * itself: a domain that cannot receive mail, or a shape it will not create. A
 * retry repeats the same answer, which is how 99 rows parked the whole dispatch
 * in the dead-letter queue on 2026-12-12, and on every attempt after that.
 *
 * Other 4xx answers stay retryable on purpose. A 401 or 403 is this service's
 * credential, not the row, and swallowing one as unmintable would hide a broken
 * deploy instead of paging someone.
 *
 * Only an error raised by the minting call is a refusal. The status alone does
 * not identify the caller: the same 422 from a lock or a bind that runs after
 * the identity was created belongs to a row that still has an identity to use,
 * and calling it final would leave that identity unbound for good.
 */
const isUnmintableRefusal = (err: unknown): boolean =>
  isClerkErrorShape(err) && err.status === 422 && !isIdentifierExists(err)

export type ClerkIdBackfillCohort = 'unresolvable' | 'all'

export type ClerkIdBackfillMode = 'count' | 'mint'

export type ClerkIdBackfillPayload = {
  mode: ClerkIdBackfillMode
  cohort: ClerkIdBackfillCohort
  limit: number
  lock: boolean
  /**
   * The highest user id this dispatch may touch, closing the window that
   * `limit` opens. Required for `mint`.
   *
   * Without it a retry is not bounded: attempt one binds some rows, a failure
   * throws, and the retry re-runs `clerk_id IS NULL ORDER BY id LIMIT n`,
   * which now starts further down the table. A dispatch limited to 10 could
   * process 19 users across two attempts, and limit exists precisely so a
   * clerk write can be staged in reviewable batches. `count` reports the window
   * it would use, so the operator passes back what they previewed.
   */
  maxUserId?: number
  /**
   * The rows the classifier could not clear, acknowledged by id. Minting
   * leaves them verified and unlocked, so whoever can receive mail at that
   * address can sign in; for a domain that lapses, that is whoever registers
   * it next. Required when such rows are in scope, because no fixed list can
   * name a custom domain and the operator has to look at the count's
   * `wouldStayUnlocked` and accept them.
   */
  allowUnlockedUserIds?: number[]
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
  /**
   * `unmintable` is a refusal Clerk will repeat for this row, so nothing is
   * gained by retrying it; `failed` is an answer a retry could change, and the
   * summary fails the job when any row carries it.
   */
  result:
    | 'bound-existing'
    | 'created'
    | 'created-locked'
    | 'skipped'
    | 'unmintable'
    | 'failed'
  clerkId?: string
  /** Clerk's HTTP status and field codes, when it answered with an error. */
  clerkStatus?: number
  clerkErrorCodes?: string[]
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
   * Locking is decided per candidate, not from the payload. `cohort: 'all'`
   * sweeps up both kinds of row, so applying one payload-wide answer would
   * either leave a mistyped-domain identity redeemable or lock a person out of
   * an account they can actually reach. Only an address that cannot receive
   * mail is ever locked, and that is a property of the address.
   */
  async runBackfill(job: JobRun<ClerkIdBackfillPayload>): Promise<void> {
    const { mode, cohort, limit, lock, allowUnlockedUserIds } = job.data

    const candidates = await this.findCandidates({
      cohort,
      limit,
      maxUserId: job.data.maxUserId,
    })

    if (mode === 'count') {
      const unresolvable = candidates.filter((candidate) =>
        isUnresolvableDomain(candidate.email),
      )
      // The rows no list classifier could name still get minted verified and
      // unlocked, so a count has to show them. An aggregate would let the one
      // risky set through unread.
      const wouldStayUnlocked = candidates.filter(
        (candidate) => !isUnresolvableDomain(candidate.email),
      )
      this.logger.info(
        {
          mode,
          cohort,
          limit,
          wouldTouch: candidates.length,
          unresolvable: unresolvable.length,
          wouldLock: lock ? unresolvable.length : 0,
          // Paired, because `mint` acknowledges by id but a human reviews by
          // email. Printing one without the other makes the staged flow
          // impossible to complete from the count output alone.
          wouldStayUnlocked: wouldStayUnlocked.map((c) => ({
            id: c.id,
            email: c.email,
          })),
          // Pass this back as `maxUserId` on the mint so the batch cannot grow
          // on a retry.
          maxUserId: candidates.at(-1)?.id ?? null,
        },
        '[ClerkIdBackfill] count',
      )
      return
    }

    // A payload that asks not to lock, over a cohort that contains an
    // address nobody could sign into, is refused rather than partly applied:
    // the operator asked for something that cannot be done safely, and half
    // of it is not what they meant.
    const usable = candidates.filter((c) => !isUnresolvableDomain(c.email))
    const unreachable = candidates.filter((c) => isUnresolvableDomain(c.email))
    if (!lock && unreachable.length > 0) {
      throw new Error(
        `Refusing to mint without lock: ${unreachable.length} candidate(s) are ` +
          'on domains that cannot receive mail and are only safe while locked.',
      )
    }

    // Fail closed on the addresses the classifier cannot clear. The fixed list
    // names most mistyped domains and never names a reachable one, but a custom
    // domain it has never seen looks exactly like a real one, and minting those
    // verified-and-unlocked is unrecoverable once bound. The operator
    // acknowledges them by id, having seen the count's `wouldStayUnlocked`.
    // Independent of `lock`: locking only ever covers rows the classifier
    // named, so `lock: true` does nothing for the rows it could not. Those are
    // the ones that need acknowledging.
    const unacknowledged =
      allowUnlockedUserIds === undefined
        ? usable
        : usable.filter((c) => !allowUnlockedUserIds.includes(c.id))
    if (unacknowledged.length > 0) {
      throw new Error(
        `Refusing to mint ${unacknowledged.length} address(es) the classifier ` +
          'cannot clear without allowUnlockedUserIds. Run count, review ' +
          'wouldStayUnlocked, and pass those ids back to accept them.',
      )
    }

    const outcomes: BackfillOutcome[] = []

    for (const candidate of candidates) {
      job.signal?.throwIfAborted()
      const shouldLock = lock && isUnresolvableDomain(candidate.email)
      outcomes.push(await this.backfillOne(candidate, shouldLock))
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
      {
        mode,
        cohort,
        lock,
        attempted: outcomes.length,
        lockable: unreachable.length,
        skippedLock: usable.length,
        ...byResult,
      },
      '[ClerkIdBackfill] summary',
    )

    // Only a `failed` row is worth another attempt. An `unmintable` one is
    // already in `byResult`, and the job finishes so the dispatch reports the
    // remainder instead of dead-lettering the whole batch over rows that can
    // never succeed.
    if (failures.length > 0) {
      // Fails the job so pg-boss retries it. The retry stays inside the first
      // attempt's id prefix, so a limited dispatch never grows past `limit`.
      throw new Error(
        `[ClerkIdBackfill] ${failures.length} user(s) failed; see the log lines`,
      )
    }
  }

  /**
   * The users this dispatch covers.
   *
   * Two shapes, and the difference is what makes the staged flow work:
   *
   * - **No `maxUserId`** (the `count` preview): take the first `limit` rows in
   *   cohort order and report the highest id as `maxUserId`. A preview has to
   *   be able to describe a batch smaller than the cohort, or there is nothing
   *   for the operator to pass back and staging is impossible.
   * - **With `maxUserId`** (the mint, and any count over a known window): read
   *   the window whole, with no `take`, and refuse if it holds more rows than
   *   `limit`. The rows attempt one bound drop out of `clerk_id IS NULL`, so a
   *   ceiling is the only thing keeping a retry inside the batch the operator
   *   reviewed. Truncating here would silently process a different set.
   */
  private async findCandidates({
    cohort,
    limit,
    maxUserId,
  }: {
    cohort: ClerkIdBackfillCohort
    limit: number
    maxUserId?: number
  }): Promise<Candidate[]> {
    const rows = await this.model.findMany({
      where: {
        clerkId: null,
        NOT: [{ email: { endsWith: TEST_USER_DOMAIN } }],
        ...(maxUserId !== undefined ? { id: { lte: maxUserId } } : {}),
      },
      select: { id: true, email: true, firstName: true, lastName: true },
      orderBy: { id: 'asc' },
    })

    const inCohort = rows
      .filter((row) => !isTestUser({ email: row.email }))
      .filter((row) => cohort === 'all' || isUnresolvableDomain(row.email))

    if (maxUserId === undefined) return inCohort.slice(0, limit)

    if (inCohort.length > limit) {
      throw new Error(
        `Refusing to run: the window holds ${inCohort.length} row(s) but limit ` +
          `is ${limit}. Pass the maxUserId a count with this limit reported, ` +
          'or raise the limit, so a retry cannot process rows nobody previewed.',
      )
    }

    return inCohort
  }

  /**
   * Binds one user to a Clerk identity, creating the identity only when none
   * exists for that address.
   *
   * The identity is looked up first because a user can already have one while
   * the row still says otherwise: that is exactly the drift the missing
   * webhook causes. Creating a second identity for the address would be
   * rejected by Clerk anyway, and treating that as a failure would make the
   * job unable to finish for a user it could have simply bound.
   *
   * Lock runs BEFORE the bind on both paths. A bound row is out of this job's
   * scope for good (`clerk_id IS NULL`), so a lock that failed once would
   * never be retried and the identity would stay redeemable on a domain
   * nobody can reach. Locking first leaves the row in scope for the retry.
   */
  private async backfillOne(
    candidate: Candidate,
    lock: boolean,
  ): Promise<BackfillOutcome> {
    const email = candidate.email.trim().toLowerCase()

    // Whether the call in flight is the one that mints an identity. A refusal
    // is only final for the row when nothing was minted yet; see
    // `isUnmintableRefusal`.
    let minting = false

    try {
      const found = await this.findVerifiedIdentity(email)

      if (found === UNVERIFIED) {
        return {
          userId: candidate.id,
          email,
          result: 'skipped',
          reason:
            'a Clerk identity holds this address unverified; a person must look',
        }
      }

      if (found) {
        if (lock) await this.lockIfNeeded(found.id)
        const bound = await this.bind(candidate.id, found.id)
        return {
          userId: candidate.id,
          email,
          result: bound ? 'bound-existing' : 'skipped',
          clerkId: found.id,
          ...(bound ? {} : { reason: 'clerk_id was already set' }),
        }
      }

      // `skipPasswordRequirement` is what lets an instance that offers
      // passwords mint an identity without one: these users never had a Clerk
      // password, and setting one here would be inventing a credential. The
      // address is created verified, which is why `lock` exists.
      //
      // `form_identifier_exists` means an earlier attempt created this
      // identity and then failed before binding it (a lock error, a timeout).
      // Re-minting cannot succeed, so resolve the identity that exists and
      // carry on with it: that is what makes a retry idempotent rather than
      // an unbounded source of credentials.
      minting = true
      const created = await clerkThrottle(() =>
        this.clerkClient.users
          .createUser({
            emailAddress: [email],
            firstName: candidate.firstName ?? undefined,
            lastName: candidate.lastName ?? undefined,
            skipPasswordRequirement: true,
          })
          .catch(async (err: unknown) => {
            if (!isIdentifierExists(err)) throw err
            const raced = await this.findVerifiedIdentity(email)
            if (!raced || raced === UNVERIFIED) throw err
            return raced
          }),
      )
      minting = false

      if (lock) await this.lockIfNeeded(created.id)

      const bound = await this.bind(candidate.id, created.id)

      if (!bound) {
        return {
          userId: candidate.id,
          email,
          result: 'skipped',
          clerkId: created.id,
          reason: 'clerk_id was already set',
        }
      }

      return {
        userId: candidate.id,
        email,
        result: lock ? 'created-locked' : 'created',
        clerkId: created.id,
      }
    } catch (err) {
      // One user's failure must not abandon the rest of the run: the summary
      // fails the job at the end for anything a retry could change, which is
      // what pages someone.
      const codes = clerkErrorCodes(err)
      return {
        userId: candidate.id,
        email,
        result: minting && isUnmintableRefusal(err) ? 'unmintable' : 'failed',
        ...(isClerkErrorShape(err) && err.status !== undefined
          ? { clerkStatus: err.status }
          : {}),
        ...(codes.length > 0 ? { clerkErrorCodes: codes } : {}),
        reason: describeError(err),
      }
    }
  }

  /**
   * The Clerk identity that owns this address *and has verified it*, `null`
   * when nobody does, or {@link UNVERIFIED} when somebody holds it unverified.
   *
   * Verification is the whole point. Any Clerk user can add an address to
   * their own account without proving they control it, so binding whichever
   * identity merely *mentions* the address hands the campaign account to
   * whoever did it. `syncEmailFromClerk` refuses the same thing for the same
   * reason: an unverified address is a claim, not ownership.
   *
   * No `limit: 1`, either: several identities can hold one address and picking
   * one arbitrarily is how the wrong account gets bound.
   */
  private async findVerifiedIdentity(
    email: string,
  ): Promise<ClerkIdentity | typeof UNVERIFIED | null> {
    const { data } = await clerkThrottle(() =>
      this.clerkClient.users.getUserList({ emailAddress: [email] }),
    )

    let sawUnverified = false
    for (const identity of data) {
      const match = identity.emailAddresses.find(
        (a) => a.emailAddress.trim().toLowerCase() === email,
      )
      if (!match) continue
      if (match.verification?.status === 'verified') return identity
      sawUnverified = true
    }

    return sawUnverified ? UNVERIFIED : null
  }

  /**
   * Locks an identity unless it is already locked. The read is what makes it
   * idempotent: the found-identity path can meet one an earlier attempt
   * already locked, and Clerk's lock is not free to repeat on every retry.
   */
  private async lockIfNeeded(clerkId: string): Promise<void> {
    const user = await clerkThrottle(() =>
      this.clerkClient.users.getUser(clerkId),
    )
    if (user.locked) return
    await clerkThrottle(() => this.clerkClient.users.lockUser(clerkId))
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
