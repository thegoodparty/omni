import type { ClerkClient } from '@clerk/backend'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'
import {
  ClerkIdBackfillPayload,
  UserClerkIdBackfillService,
} from './userClerkIdBackfill.service'

const service = useTestService({ jobs: true })

describe('the userClerkIdBackfill job', () => {
  let clerkClient: ClerkClient
  let backfill: UserClerkIdBackfillService
  let nextId: number

  const payload = (
    overrides: Partial<ClerkIdBackfillPayload> = {},
  ): ClerkIdBackfillPayload => ({
    mode: 'mint',
    cohort: 'all',
    limit: 100,
    lock: true,
    ...overrides,
  })

  // Only the payload matters: JobRun's other fields are pg-boss plumbing.
  const run = (overrides: Partial<ClerkIdBackfillPayload> = {}) =>
    backfill.runBackfill({
      data: payload(overrides),
    } as Parameters<UserClerkIdBackfillService['runBackfill']>[0])

  const makeUser = (email: string, createdAt?: Date) =>
    service.prisma.user.create({
      data: {
        email,
        firstName: 'Legacy',
        lastName: 'User',
        ...(createdAt ? { createdAt } : {}),
      },
    })

  beforeEach(() => {
    clerkClient = service.app.get<ClerkClient>(CLERK_CLIENT_PROVIDER_TOKEN)
    backfill = service.app.get(UserClerkIdBackfillService)
    nextId = 0

    // No identity exists for an address until createUser makes one, which is
    // the state every user in the backfill is in.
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

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('refuses to mint on unresolvable domains unless it will lock', async () => {
    await makeUser('someone@gmail.con')

    await expect(run({ cohort: 'unresolvable', lock: false })).rejects.toThrow(
      /Refusing to mint without lock/,
    )

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
  })

  it('writes nothing on a count run', async () => {
    await makeUser('counter@gmail.com')

    await run({ mode: 'count' })

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
    expect(await service.prisma.user.count({ where: { clerkId: null } })).toBe(
      1,
    )
  })

  it('mints an identity and binds it to the row', async () => {
    const user = await makeUser('bind.me@gmail.com')

    await run()

    const reread = await service.prisma.user.findUnique({
      where: { id: user.id },
    })
    expect(reread?.clerkId).toBe('user_backfill_0')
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
      data: [{ id: 'user_existing' }],
    } as never)

    await run()

    expect(clerkClient.users.createUser).not.toHaveBeenCalled()
    expect(
      await service.prisma.user.findFirst({
        where: { email: 'already.in.clerk@gmail.com' },
      }),
    ).toMatchObject({ clerkId: 'user_existing' })
  })

  it('locks the identities it mints when asked', async () => {
    await makeUser('lockable@gmail.con')

    await run({ cohort: 'unresolvable', lock: true })

    expect(clerkClient.users.lockUser).toHaveBeenCalledWith('user_backfill_0')
  })

  // A bound row is out of scope forever, so a lock that fails after the bind
  // could never be retried. Lock runs first, which is what this pins.
  it('leaves the row unbound when the lock fails, so a retry covers it', async () => {
    await makeUser('lockfails@gmail.con')
    vi.spyOn(clerkClient.users, 'lockUser').mockRejectedValueOnce(
      new Error('clerk 503'),
    )

    await expect(run({ cohort: 'unresolvable', lock: true })).rejects.toThrow(
      /1 user\(s\) failed/,
    )

    expect(
      await service.prisma.user.count({
        where: { email: 'lockfails@gmail.con', clerkId: null },
      }),
    ).toBe(1)
  })

  it('locks an identity it only binds, when lock is set', async () => {
    await makeUser('existing.needs.lock@gmail.con')
    vi.spyOn(clerkClient.users, 'getUserList').mockResolvedValue({
      data: [{ id: 'user_existing_unlocked' }],
    } as never)
    vi.spyOn(clerkClient.users, 'getUser').mockResolvedValue({
      id: 'user_existing_unlocked',
      locked: false,
    } as never)

    await run({ cohort: 'unresolvable', lock: true })

    expect(clerkClient.users.lockUser).toHaveBeenCalledWith(
      'user_existing_unlocked',
    )
  })

  it('does not re-lock an identity already locked', async () => {
    await makeUser('already.locked@gmail.con')
    vi.spyOn(clerkClient.users, 'getUserList').mockResolvedValue({
      data: [{ id: 'user_already_locked' }],
    } as never)
    vi.spyOn(clerkClient.users, 'getUser').mockResolvedValue({
      id: 'user_already_locked',
      locked: true,
    } as never)

    await run({ cohort: 'unresolvable', lock: true })

    expect(clerkClient.users.lockUser).not.toHaveBeenCalled()
  })

  it('leaves an identity unlocked when lock is false', async () => {
    await makeUser('unlocked@gmail.com')

    await run({ lock: false })

    expect(clerkClient.users.lockUser).not.toHaveBeenCalled()
  })

  it('reports failures and leaves the rest of the run intact', async () => {
    await makeUser('fails.first@gmail.com')
    await makeUser('works.second@gmail.com')
    vi.mocked(clerkClient.users.createUser).mockImplementationOnce(async () => {
      throw new Error('clerk is down')
    })

    await expect(run()).rejects.toThrow(/1 user\(s\) failed/)

    const bound = await service.prisma.user.findMany({
      where: {
        clerkId: { not: null },
        email: { in: ['fails.first@gmail.com', 'works.second@gmail.com'] },
      },
      select: { email: true },
    })
    expect(bound.map((u) => u.email)).toEqual(['works.second@gmail.com'])
  })

  it('does not touch a row a real sign-in bound mid-run', async () => {
    const user = await makeUser('raced@gmail.com')
    // A sign-in lands between the candidate query and the write.
    vi.spyOn(clerkClient.users, 'getUserList').mockImplementation(async () => {
      await service.prisma.user.update({
        where: { id: user.id },
        data: { clerkId: 'user_from_real_login' },
      })
      return { data: [] } as never
    })

    await run()

    const reread = await service.prisma.user.findUnique({
      where: { id: user.id },
    })
    expect(reread?.clerkId).toBe('user_from_real_login')
  })

  it('skips test-domain and QA fixture rows', async () => {
    await makeUser('someone@test.goodparty.org')
    await makeUser(
      'qa-11111111-1111-1111-1111-111111111111+clerk_test@goodparty.org',
    )
    await makeUser('real@gmail.com')

    await run()

    expect(clerkClient.users.createUser).toHaveBeenCalledTimes(1)
    expect(clerkClient.users.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ emailAddress: ['real@gmail.com'] }),
    )
  })

  // A `qa-` prefix is not what makes a fixture: only the exact qa-<uuid>
  // shape is. A SQL prefix filter here would drop this staff alias and leave
  // its clerk_id NULL for good, which blocks the NOT NULL migration.
  it('includes a staff qa- alias that is not a fixture', async () => {
    await makeUser('qa-team@goodparty.org')

    await run()

    expect(clerkClient.users.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ emailAddress: ['qa-team@goodparty.org'] }),
    )
  })
})
