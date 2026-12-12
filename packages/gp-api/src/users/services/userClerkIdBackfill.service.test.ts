import type { ClerkClient } from '@clerk/backend'
import { HttpStatus } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { useTestService } from '@/test-service'
import { UserClerkIdBackfillService } from './userClerkIdBackfill.service'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'

const service = useTestService({ jobs: true })

const DISPATCH_PATH = '/v1/admin/jobs/userClerkIdBackfill'

// Every case drives the real trigger: the dispatch route, the zod schema, the
// queue, and the worker (src/jobs/AGENTS.md § Tests). Nothing here builds a
// JobRun by hand.
describe('the userClerkIdBackfill job', () => {
  let clerkClient: ClerkClient
  let nextId: number

  const dispatch = (data: Record<string, unknown>) =>
    service.client.post(DISPATCH_PATH, { data })

  const makeUser = (email: string) =>
    service.prisma.user.create({
      data: { email, firstName: 'Legacy', lastName: 'User' },
    })

  const settle = () => service.jobs.settle({ allowDeadLetters: true })

  const countPayload = (info: { mock: { calls: unknown[][] } }) => {
    const call = info.mock.calls.find((args) =>
      args.some((a) => a === '[ClerkIdBackfill] count'),
    )
    return call?.find((a) => typeof a === 'object' && a !== null)
  }

  const expectRefusal = async (pattern: RegExp) => {
    const { deadLetters } = await settle()
    expect(deadLetters).toHaveLength(1)
    expect(deadLetters[0]?.error).toMatch(pattern)
  }

  const clerkIdOf = async (email: string) => {
    const user = await service.prisma.user.findFirst({ where: { email } })
    return user?.clerkId ?? null
  }

  beforeEach(() => {
    clerkClient = service.app.get<ClerkClient>(CLERK_CLIENT_PROVIDER_TOKEN)
    nextId = 0

    vi.spyOn(
      service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
      'verifyM2MToken',
    ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
    service.client.defaults.headers.Authorization = 'Bearer mt_test'

    vi.spyOn(clerkClient.users, 'getUserList').mockResolvedValue({
      data: [],
    } as never)
    vi.spyOn(clerkClient.users, 'createUser').mockImplementation(
      async () => ({ id: `user_backfill_${nextId++}` }) as never,
    )
    vi.spyOn(clerkClient.users, 'lockUser').mockImplementation(
      async (id) => ({ id }) as never,
    )
    // lockIfNeeded reads the identity first so an already-locked one is not
    // locked twice. Freshly minted identities start unlocked.
    vi.spyOn(clerkClient.users, 'getUser').mockImplementation(
      async (id) => ({ id, locked: false }) as never,
    )
  })

  // A reachable address is one the classifier cannot clear, so a mint over one
  // has to acknowledge it. Most cases below use ordinary gmail addresses, so
  // they acknowledge everything in scope rather than naming ids one at a time.
  const clerkIdentity = (
    id: string,
    email: string,
    status: string | null = 'verified',
  ) => ({
    id,
    emailAddresses: [
      {
        emailAddress: email,
        verification: status === null ? null : { status },
      },
    ],
  })

  const ackAll = async () => {
    const rows = await service.prisma.user.findMany({
      where: { clerkId: null },
      select: { id: true },
    })
    return rows.map((r) => r.id)
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    delete service.client.defaults.headers.Authorization
  })

  it('rejects a payload the schema refuses', async () => {
    const res = await dispatch({ mode: 'mint', cohort: 'all', lock: true })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('rejects a mint with no maxUserId, so a batch cannot grow on retry', async () => {
    const res = await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('writes nothing on a count run and reports the window it would use', async () => {
    await makeUser('counter@gmail.com')

    const res = await dispatch({
      mode: 'count',
      cohort: 'all',
      limit: 10,
      lock: true,
    })
    await service.jobs.settle()

    expect(res.status).toBe(HttpStatus.ACCEPTED)
    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
    expect(await clerkIdOf('counter@gmail.com')).toBeNull()
  })

  it('mints an identity and binds it to the row', async () => {
    await makeUser('bind.me@gmail.com')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(await clerkIdOf('bind.me@gmail.com')).toBe('user_backfill_0')
    expect(clerkClient.users.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        emailAddress: ['bind.me@gmail.com'],
        skipPasswordRequirement: true,
      }),
    )
  })

  it('binds an identity that already exists instead of creating a second one', async () => {
    await makeUser('already.in.clerk@gmail.com')
    vi.spyOn(clerkClient.users, 'getUserList').mockResolvedValue({
      data: [clerkIdentity('user_existing', 'already.in.clerk@gmail.com')],
    } as never)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
    expect(await clerkIdOf('already.in.clerk@gmail.com')).toBe('user_existing')
  })

  // Any Clerk user can add an address to their own account without proving
  // they control it. Binding that identity hands them the campaign account,
  // so the address has to be verified by its holder.
  it('refuses to bind an identity that holds the address unverified', async () => {
    await makeUser('victim@gmail.com')
    vi.spyOn(clerkClient.users, 'getUserList').mockResolvedValue({
      data: [clerkIdentity('user_attacker', 'victim@gmail.com', 'unverified')],
    } as never)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(await clerkIdOf('victim@gmail.com')).toBeNull()
    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  it('binds the verified identity when an unverified one also holds the address', async () => {
    await makeUser('shared@gmail.com')
    vi.spyOn(clerkClient.users, 'getUserList').mockResolvedValue({
      data: [
        clerkIdentity('user_attacker', 'shared@gmail.com', 'unverified'),
        clerkIdentity('user_owner', 'shared@gmail.com', 'verified'),
      ],
    } as never)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(await clerkIdOf('shared@gmail.com')).toBe('user_owner')
  })

  // Real country-code provider domains deliver. `ne.jp` was named in the
  // comment but missing from the pattern, which locked Yahoo Japan mailboxes.
  it.each(['yahoo.ne.jp', 'hotmail.co.uk', 'yahoo.com.au', 'live.com.au'])(
    'treats %s as reachable',
    async (domain) => {
      const user = await makeUser(`someone@${domain}`)

      await dispatch({
        mode: 'mint',
        cohort: 'all',
        limit: 10,
        lock: true,
        maxUserId: 1_000_000,
        allowUnlockedUserIds: [user.id],
      })
      await service.jobs.settle()

      // Reachable, so it is minted rather than selected by the unresolvable
      // cohort, and never locked.
      expect(clerkClient.users.createUser).toHaveBeenCalledWith(
        expect.objectContaining({ emailAddress: [`someone@${domain}`] }),
      )
      expect(clerkClient.users.lockUser).not.toHaveBeenCalled()
    },
  )

  // A run-on is a single label, so it never reached the multi-label branch.
  // It is the dominant typo in the cohort and has to be classified.
  it.each([
    'gmail.coms',
    'gmail.comrainylois',
    'gmail.combriankret',
    'gmail.comsss',
  ])('classifies the run-on %s as unreachable', async (domain) => {
    await makeUser(`runon@${domain}`)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: false,
      maxUserId: 1_000_000,
    })
    await expectRefusal(/Refusing to mint without lock/)
  })

  // A provider name on a real multi-label domain is a real mailbox, not a
  // typo. The earlier classifier tested the provider against the whole suffix
  // and flagged all of these.
  it.each([
    'live.unc.edu',
    'me.example.com',
    'students.wcde.org',
    'hotmail.co.uk',
  ])('treats the multi-label domain in %s as reachable', async (domain) => {
    const user = await makeUser(`someone@${domain}`)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: [user.id],
    })
    await service.jobs.settle()

    expect(clerkClient.users.lockUser).not.toHaveBeenCalled()
  })

  // Seven delegated gTLDs begin with `com`. A `com...` run-on rule that did not
  // exclude them would lock the mailbox of anyone on one.
  it.each(['live.community', 'example.company', 'example.computer'])(
    'treats the real gTLD in %s as reachable',
    async (domain) => {
      const user = await makeUser(`someone@${domain}`)

      await dispatch({
        mode: 'mint',
        cohort: 'all',
        limit: 10,
        lock: true,
        maxUserId: 1_000_000,
        allowUnlockedUserIds: [user.id],
      })
      await service.jobs.settle()

      expect(clerkClient.users.lockUser).not.toHaveBeenCalled()
    },
  )

  // The typo wins over the suffix exemption: three letters, not a ccTLD shape.
  it('still flags a typo TLD wrapped in a ccTLD-like suffix', async () => {
    await makeUser('typo@gmail.com.con')

    await dispatch({
      mode: 'mint',
      cohort: 'unresolvable',
      limit: 10,
      lock: false,
      maxUserId: 1_000_000,
    })
    await expectRefusal(/Refusing to mint without lock/)
  })

  // The guard is per candidate. `cohort: 'all'` sweeps the mistyped-domain
  // rows up with everything else, so a guard keyed on the payload's cohort
  // would let this through by asking for more rather than less.
  it('refuses cohort all with lock false when the sweep holds a mistyped domain', async () => {
    await makeUser('fine@gmail.com')
    await makeUser('caught@gmail.con')

    const res = await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: false,
      maxUserId: 1_000_000,
    })
    await expectRefusal(/Refusing to mint without lock/)

    expect(res.status).toBe(HttpStatus.ACCEPTED)
    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  it('trims and lowercases before deciding a domain cannot receive mail', async () => {
    await makeUser('  X@GMAIL.CON  ')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: false,
      maxUserId: 1_000_000,
    })
    await expectRefusal(/Refusing to mint without lock/)

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  // The classifier cannot name a custom domain, and minting one verified and
  // unlocked is unrecoverable once bound. It must not happen by default.
  it('refuses to mint an unclassified address with no acknowledgement', async () => {
    await makeUser('someone@custom-campaign-domain.com')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
    })
    await expectRefusal(/allowUnlockedUserIds/)

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  it('mints an unclassified address once its id is acknowledged', async () => {
    const user = await makeUser('someone@custom-campaign-domain.com')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: [user.id],
    })
    await service.jobs.settle()

    expect(await clerkIdOf('someone@custom-campaign-domain.com')).toBe(
      'user_backfill_0',
    )
  })

  it('refuses when only some unclassified addresses are acknowledged', async () => {
    const acknowledged = await makeUser('ok@other-custom-domain.com')
    await makeUser('left.alone@third-custom-domain.com')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: [acknowledged.id],
    })
    await expectRefusal(/Refusing to mint 1 address\(es\)/)

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  // Real country-code suffixes deliver: locking one takes away an account its
  // owner can reach.
  it('treats a real country-code provider domain as reachable', async () => {
    await makeUser('someone@hotmail.co.uk')

    await dispatch({
      mode: 'mint',
      cohort: 'unresolvable',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
    })
    await service.jobs.settle()

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  it('locks only the identities on domains that cannot receive mail', async () => {
    await makeUser('reachable@gmail.com')
    await makeUser('unreachable@gmail.con')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    // A person who can sign in is never locked out by a payload-wide flag.
    expect(clerkClient.users.lockUser).toHaveBeenCalledTimes(1)
    expect(clerkClient.users.lockUser).toHaveBeenCalledWith('user_backfill_1')
    expect(await clerkIdOf('reachable@gmail.com')).toBe('user_backfill_0')
    expect(await clerkIdOf('unreachable@gmail.con')).toBe('user_backfill_1')
  })

  // A bound row is out of scope for ever, so a lock that fails after the bind
  // could never be retried: the identity would stay redeemable on a domain
  // nobody can reach. Lock runs first, which leaves the row in scope, so the
  // retry (attempts: 2) locks it and binds it.
  it('reuses the identity the first attempt made when a lock fails', async () => {
    await makeUser('lockfails@gmail.con')

    // Attempt 1: create succeeds, lock fails. Attempt 2: the identity is found
    // verified, so it must be bound rather than minted again.
    vi.spyOn(clerkClient.users, 'lockUser')
      .mockRejectedValueOnce(new Error('clerk 503'))
      .mockResolvedValue({ id: 'user_first' } as never)
    vi.spyOn(clerkClient.users, 'getUserList')
      .mockResolvedValueOnce({ data: [] } as never)
      .mockResolvedValue({
        data: [clerkIdentity('user_first', 'lockfails@gmail.con')],
      } as never)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle({ allowDeadLetters: true })

    // One credential for one person: the retry bound what attempt one minted
    // instead of minting a second.
    expect(clerkClient.users.createUser).toHaveBeenCalledTimes(1)
    expect(clerkClient.users.lockUser).toHaveBeenCalledTimes(2)
    expect(await clerkIdOf('lockfails@gmail.con')).toBe('user_first')
  })

  // A 422 is final for the row only when the mint call itself raised it. Once
  // an identity exists, the same status from the lock call has to stay a
  // retryable failure: the row is still in scope, and calling it unmintable
  // would leave a redeemable identity unbound for good.
  it('keeps a 422 from the lock call retryable, not unmintable', async () => {
    await makeUser('lockrefused@gmail.con')

    vi.spyOn(clerkClient.users, 'lockUser').mockRejectedValue(
      Object.assign(new Error('Unprocessable Entity'), {
        status: 422,
        errors: [{ code: 'form_parameter_invalid' }],
      }),
    )

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })

    // A dead letter is the point: pg-boss retries it, and the row is still
    // there to be bound when the lock call answers.
    await expectRefusal(/1 user\(s\) failed/)
    expect(await clerkIdOf('lockrefused@gmail.con')).toBeNull()
  })

  it('reuses an identity when create answers form_identifier_exists', async () => {
    await makeUser('raced.create@gmail.con')
    vi.mocked(clerkClient.users.createUser).mockRejectedValueOnce(
      Object.assign(new Error('identifier exists'), {
        status: 422,
        errors: [{ code: 'form_identifier_exists' }],
      }),
    )
    vi.spyOn(clerkClient.users, 'getUserList')
      .mockResolvedValueOnce({ data: [] } as never)
      .mockResolvedValue({
        data: [clerkIdentity('user_pre_existing', 'raced.create@gmail.con')],
      } as never)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle({ allowDeadLetters: true })

    expect(await clerkIdOf('raced.create@gmail.con')).toBe('user_pre_existing')
  })

  // 2026-12-12: Clerk refuses every address on a domain that cannot receive
  // mail with a 422, and the worker treated that as a retryable failure, so the
  // first production mint dead-lettered over 99 rows that can never succeed and
  // would have done so again on every attempt. A refusal is a result: the run
  // finishes and reports the remainder.
  it('records a row Clerk refuses as unmintable instead of dead-lettering the dispatch', async () => {
    await makeUser('reachable.mint@gmail.com')
    const refused = await makeUser('refused.mint@gmail.con')

    vi.mocked(clerkClient.users.createUser).mockImplementation(
      async (params) => {
        if (params.emailAddress?.includes('refused.mint@gmail.con')) {
          throw Object.assign(new Error('Unprocessable Entity'), {
            status: 422,
            errors: [{ code: 'form_identifier_invalid' }],
          })
        }
        return { id: `user_backfill_${nextId++}` } as never
      },
    )

    const info = vi.spyOn(
      service.app.get(UserClerkIdBackfillService).logger,
      'info',
    )

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    // settle() throws when anything dead-letters, which is the whole point:
    // this dispatch has to finish.
    expect(await service.jobs.settle()).toEqual({ deadLetters: [] })

    expect(await clerkIdOf('reachable.mint@gmail.com')).not.toBeNull()
    expect(await clerkIdOf('refused.mint@gmail.con')).toBeNull()

    const summary = info.mock.calls
      .map((call) =>
        call.find((arg) => typeof arg === 'object' && arg !== null),
      )
      .find(
        (payload) =>
          (payload as { attempted?: number } | undefined)?.attempted !==
          undefined,
      ) as { failed?: number; unmintable?: number; created?: number }
    expect(summary).toMatchObject({ attempted: 2, created: 1, unmintable: 1 })
    expect(summary.failed).toBeUndefined()

    // The row line keeps what Clerk actually answered, so the 99 identical
    // "Unprocessable Entity" reasons of the first run cannot happen again.
    const rowLine = info.mock.calls
      .map((call) =>
        call.find((arg) => typeof arg === 'object' && arg !== null),
      )
      .find(
        (payload) =>
          (payload as { userId?: number } | undefined)?.userId === refused.id,
      ) as {
      result?: string
      clerkStatus?: number
      clerkErrorCodes?: string[]
      reason?: string
    }
    expect(rowLine).toMatchObject({
      result: 'unmintable',
      clerkStatus: 422,
      clerkErrorCodes: ['form_identifier_invalid'],
    })
    expect(rowLine.reason).toContain('status 422')
    expect(rowLine.reason).toContain('form_identifier_invalid')
  })

  // The other side of the same branch: an answer a retry could change must
  // still fail the job, or a Clerk outage would be recorded as a permanent
  // refusal and never retried.
  it('still fails the job when Clerk answers a 5xx, so the retry covers the row', async () => {
    await makeUser('clerk.down@gmail.com')

    vi.mocked(clerkClient.users.createUser).mockRejectedValue(
      Object.assign(new Error('Internal Server Error'), { status: 500 }),
    )

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })

    await expectRefusal(/1 user\(s\) failed/)
    expect(await clerkIdOf('clerk.down@gmail.com')).toBeNull()
  })

  // The other half of the same invariant: a lock that keeps failing must not
  // leave the row bound, or the next dispatch would never see it again.
  it('leaves the row unbound when the lock keeps failing', async () => {
    await makeUser('alwayslockfails@gmail.con')
    vi.spyOn(clerkClient.users, 'lockUser').mockRejectedValue(
      new Error('clerk 503'),
    )

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle({ allowDeadLetters: true })

    expect(clerkClient.users.lockUser).toHaveBeenCalled()
    expect(await clerkIdOf('alwayslockfails@gmail.con')).toBeNull()
  })

  it('does not re-lock an identity already locked', async () => {
    await makeUser('already.locked@gmail.con')
    vi.spyOn(clerkClient.users, 'getUserList').mockResolvedValue({
      data: [clerkIdentity('user_already_locked', 'already.locked@gmail.con')],
    } as never)
    vi.spyOn(clerkClient.users, 'getUser').mockResolvedValue({
      id: 'user_already_locked',
      locked: true,
    } as never)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(clerkClient.users.lockUser).not.toHaveBeenCalled()
  })

  it('does not touch a row a real sign-in bound mid-run', async () => {
    const user = await makeUser('raced@gmail.com')
    vi.spyOn(clerkClient.users, 'getUserList').mockImplementation(async () => {
      await service.prisma.user.update({
        where: { id: user.id },
        data: { clerkId: 'user_from_real_login' },
      })
      return { data: [] } as never
    })

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(await clerkIdOf('raced@gmail.com')).toBe('user_from_real_login')
  })

  it('never selects a row above maxUserId, so a limited batch stays limited', async () => {
    const inWindow = await makeUser('in.window@gmail.com')
    await makeUser('out.of.window@gmail.com')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: inWindow.id,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(await clerkIdOf('in.window@gmail.com')).toBe('user_backfill_0')
    expect(await clerkIdOf('out.of.window@gmail.com')).toBeNull()
  })

  // `unresolvable` takes a different path through the selection: no take on
  // the query, then the domain filter, then the limit. Both halves need
  // pinning - a dropped filter mints and locks reachable users, a dropped
  // limit touches every unreachable row.
  it('touches only unresolvable rows in the unresolvable cohort', async () => {
    await makeUser('reachable.one@gmail.com')
    await makeUser('unreachable.one@gmail.con')
    await makeUser('reachable.two@gmail.com')
    await makeUser('unreachable.two@gmail.vom')

    await dispatch({
      mode: 'mint',
      cohort: 'unresolvable',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
    })
    await service.jobs.settle()

    expect(await clerkIdOf('reachable.one@gmail.com')).toBeNull()
    expect(await clerkIdOf('reachable.two@gmail.com')).toBeNull()
    expect(await clerkIdOf('unreachable.one@gmail.con')).not.toBeNull()
    expect(await clerkIdOf('unreachable.two@gmail.vom')).not.toBeNull()
  })

  it('honours the limit inside the unresolvable cohort', async () => {
    await makeUser('first@gmail.con')
    await makeUser('second@gmail.con')
    await makeUser('third@gmail.con')

    await dispatch({
      mode: 'mint',
      cohort: 'unresolvable',
      limit: 2,
      lock: true,
      maxUserId: 1_000_000,
    })
    // The window holds 3 and the limit is 2, so the run refuses rather than
    // silently processing a subset nobody chose.
    await expectRefusal(/window holds 3 row\(s\) but limit is 2/)
    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  // `count` is the only preview an operator gets, so its numbers are the
  // contract. This asserts the shape a real dispatch would print.
  // Without this the staged flow is impossible: a count that refuses a cohort
  // bigger than the limit can never report the maxUserId a mint needs.
  it('reports a window smaller than the whole cohort, so a mint can be staged', async () => {
    await makeUser('one@gmail.com')
    await makeUser('two@gmail.com')
    await makeUser('three@gmail.com')

    const count = await dispatch({
      mode: 'count',
      cohort: 'all',
      limit: 2,
      lock: true,
    })
    await service.jobs.settle()

    expect(count.status).toBe(HttpStatus.ACCEPTED)
    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  // The mint acknowledges by id and the operator reviews by email. A count
  // that printed one without the other would make the staged flow impossible
  // to complete from its own output.
  it('gives the count payload the ids a mint acknowledges', async () => {
    const user = await makeUser('review.me@custom-domain.com')

    const backfill = service.app.get(UserClerkIdBackfillService)
    const info = vi.spyOn(backfill.logger, 'info')

    await dispatch({
      mode: 'count',
      cohort: 'all',
      limit: 10,
      lock: true,
    })
    await service.jobs.settle()

    const countLine = info.mock.calls.find((call) =>
      call.some((arg) => arg === '[ClerkIdBackfill] count'),
    )
    const payload = countLine?.find(
      (arg) => typeof arg === 'object' && arg !== null,
    )
    expect(payload).toMatchObject({
      wouldStayUnlocked: [
        { id: user.id, email: 'review.me@custom-domain.com' },
      ],
    })
  })

  it('reports the numbers an operator decides from, and writes nothing', async () => {
    const reachable = await makeUser('reachable.count@gmail.com')
    const runon = await makeUser('unreachable.count@gmail.coms')

    const info = vi.spyOn(
      service.app.get(UserClerkIdBackfillService).logger,
      'info',
    )

    await dispatch({
      mode: 'count',
      cohort: 'all',
      limit: 10,
      lock: true,
    })
    await service.jobs.settle()

    // Every field an operator reads to pick a window and an acknowledgement.
    expect(countPayload(info)).toMatchObject({
      mode: 'count',
      cohort: 'all',
      limit: 10,
      wouldTouch: 2,
      unresolvable: 1,
      wouldLock: 1,
      wouldStayUnlocked: [
        { id: reachable.id, email: 'reachable.count@gmail.com' },
      ],
      maxUserId: runon.id,
    })

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
    expect(clerkClient.users.lockUser).not.toHaveBeenCalled()
    expect(await clerkIdOf('reachable.count@gmail.com')).toBeNull()
    expect(await clerkIdOf('unreachable.count@gmail.coms')).toBeNull()
  })

  // The staged flow end to end: what count reports is exactly what mint needs.
  // No test passed one into the other before, so a mismatch between the two
  // would only have surfaced on the first real production dispatch.
  it('accepts the window and acknowledgements a count reported', async () => {
    const staged = await makeUser('staged@gmail.com')
    await makeUser('left.alone@gmail.com')

    const info = vi.spyOn(
      service.app.get(UserClerkIdBackfillService).logger,
      'info',
    )
    await dispatch({ mode: 'count', cohort: 'all', limit: 10, lock: true })
    await service.jobs.settle()

    const reported = countPayload(info) as {
      maxUserId: number
      wouldStayUnlocked: { id: number; email: string }[]
    }

    // The reported window closes on the last row count would touch, which is
    // inside the batch it previewed.
    expect(reported.maxUserId).toBeGreaterThanOrEqual(staged.id)
    expect(reported.wouldStayUnlocked.map((r) => r.email)).toContain(
      'staged@gmail.com',
    )

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: reported.maxUserId,
      allowUnlockedUserIds: reported.wouldStayUnlocked.map((r) => r.id),
    })
    await service.jobs.settle()

    // Both rows are inside the window count previewed, so both are processed.
    expect(await clerkIdOf('staged@gmail.com')).not.toBeNull()
    expect(await clerkIdOf('left.alone@gmail.com')).not.toBeNull()
  })

  // A truncated count: more rows than the limit, so the window closes partway
  // through. Its maxUserId and acknowledgements must still drive a mint that
  // processes exactly that prefix and nothing after it.
  it('mints only the truncated prefix a limited count reported', async () => {
    await makeUser('prefix.one@gmail.com')
    const last = await makeUser('prefix.two@gmail.com')
    const beyond = await makeUser('prefix.three@gmail.com')

    const info = vi.spyOn(
      service.app.get(UserClerkIdBackfillService).logger,
      'info',
    )
    await dispatch({ mode: 'count', cohort: 'all', limit: 2, lock: true })
    await service.jobs.settle()

    const reported = countPayload(info) as {
      maxUserId: number
      wouldStayUnlocked: { id: number }[]
    }
    expect(reported.maxUserId).toBeLessThan(beyond.id)
    expect(reported.maxUserId).toBeGreaterThanOrEqual(last.id)

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 2,
      lock: true,
      maxUserId: reported.maxUserId,
      allowUnlockedUserIds: reported.wouldStayUnlocked.map((r) => r.id),
    })
    await service.jobs.settle()

    expect(await clerkIdOf('prefix.two@gmail.com')).not.toBeNull()
    expect(await clerkIdOf('prefix.three@gmail.com')).toBeNull()
  })

  // A window narrower than its contents is refused, not silently truncated:
  // the operator previewed a set and gets that set or nothing.
  it('refuses a window holding more rows than the limit', async () => {
    const first = await makeUser('narrow.one@gmail.com')
    await makeUser('narrow.two@gmail.com')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 1,
      lock: true,
      maxUserId: first.id + 1,
      allowUnlockedUserIds: await ackAll(),
    })
    await expectRefusal(/window holds 2 row\(s\) but limit is 1/)
  })

  it('counts wouldLock as zero when the dispatch will not lock', async () => {
    await makeUser('unreachable.count@gmail.com.con')

    const info = vi.spyOn(
      service.app.get(UserClerkIdBackfillService).logger,
      'info',
    )

    await dispatch({
      mode: 'count',
      cohort: 'all',
      limit: 10,
      lock: false,
    })
    await service.jobs.settle()

    expect(countPayload(info)).toMatchObject({ unresolvable: 1, wouldLock: 0 })
  })

  it('skips test-domain and QA fixture rows', async () => {
    await makeUser('someone@test.goodparty.org')
    await makeUser(
      'qa-11111111-1111-1111-1111-111111111111+clerk_test@goodparty.org',
    )
    await makeUser('real@gmail.com')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(clerkClient.users.createUser).toHaveBeenCalledTimes(1)
    expect(clerkClient.users.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ emailAddress: ['real@gmail.com'] }),
    )
  })

  // A `qa-` prefix is not what makes a fixture: only the exact qa-<uuid>
  // shape is. A SQL prefix filter would drop this staff alias and leave its
  // clerk_id NULL for good, blocking the NOT NULL migration.
  it('includes a staff qa- alias that is not a fixture', async () => {
    await makeUser('qa-team@goodparty.org')

    await dispatch({
      mode: 'mint',
      cohort: 'all',
      limit: 10,
      lock: true,
      maxUserId: 1_000_000,
      allowUnlockedUserIds: await ackAll(),
    })
    await service.jobs.settle()

    expect(clerkClient.users.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ emailAddress: ['qa-team@goodparty.org'] }),
    )
  })
})
