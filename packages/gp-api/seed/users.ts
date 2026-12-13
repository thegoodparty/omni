import { Prisma, PrismaClient, User } from '../src/generated/prisma'
import { createClerkClient } from '@clerk/backend'
import pmap from 'p-map'
import { userFactory } from './factories/user.factory'
import {
  ensureBcryptHash,
  hashPasswordSync,
} from '../src/users/util/passwords.util'
import { clerkThrottle } from '../src/vendors/clerk/util/clerkThrottle.util'

const NUM_USERS = 20

const ADMIN_STRIPE_CUSTOMER_ID = 'cus_RWKP2JnywRA590'

// Clerk rejects `.local` addresses (422 form_param_format_invalid), which left
// every seeded environment without a Clerk-backed admin or candidate to log in
// as. `example.com` is IANA-reserved, so it validates without being routable,
// and unlike `@test.goodparty.org` it is not swept by `deleteTestUsers`.
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@example.com'
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'testPassword123'
const CANDIDATE_EMAIL = process.env.CANDIDATE_EMAIL || 'candidate@example.com'
const CANDIDATE_PASSWORD = process.env.CANDIDATE_PASSWORD || 'testPassword123'

const ADMIN_FIRST_NAME = 'Test'
const ADMIN_LAST_NAME = 'Admin'
export const ADMIN_USER = {
  email: ADMIN_EMAIL,
  password: hashPasswordSync(ADMIN_PASSWORD),
  hasPassword: true,
  firstName: ADMIN_FIRST_NAME,
  lastName: ADMIN_LAST_NAME,
  name: `${ADMIN_FIRST_NAME} ${ADMIN_LAST_NAME}`,
  metaData: {
    customerId: ADMIN_STRIPE_CUSTOMER_ID,
  },
}

const SALES_PASSWORD = 'iDoTalkAboutFightClub1'
const SALES_USER = {
  email: 'sales@fightclub.org',
  password: hashPasswordSync(SALES_PASSWORD),
  hasPassword: true,
}

const CANDIDATE_USER = {
  email: CANDIDATE_EMAIL,
  password: hashPasswordSync(CANDIDATE_PASSWORD),
  hasPassword: true,
  firstName: 'Test',
  lastName: 'Candidate',
  name: 'Test Candidate',
}

const SERVE_PASSWORD = 'serveFightClubGreatAgain123'
export const SERVE_USER = {
  email: 'serve@fightclub.org',
  password: hashPasswordSync(SERVE_PASSWORD),
  hasPassword: true,
}

const VISITOR_PASSWORD = 'tellMeAllAboutFightClub123'
const USER_W_NO_CAMPAIGN = {
  email: 'visitor@fightclub.org',
  password: hashPasswordSync(VISITOR_PASSWORD),
  hasPassword: true,
}

export interface ClerkSeedUser {
  email: string
  passwordDigest: string
  firstName: string
  lastName: string
}

export const ensureClerkUser = async (
  prisma: PrismaClient,
  localUserId: number,
  userData: ClerkSeedUser,
) => {
  const secretKey = process.env.CLERK_SECRET_KEY
  if (!secretKey) {
    console.log(
      `  [SKIP] No CLERK_SECRET_KEY — skipping Clerk sync for ${userData.email}`,
    )
    return
  }

  const clerk = createClerkClient({ secretKey })

  try {
    const clerkUser = await clerkThrottle(() =>
      clerk.users.createUser({
        emailAddress: [userData.email],
        passwordDigest: ensureBcryptHash(userData.passwordDigest),
        passwordHasher: 'bcrypt' as const,
        skipPasswordChecks: true,
        firstName: userData.firstName,
        lastName: userData.lastName,
        skipLegalChecks: true,
        externalId: String(localUserId),
      }),
    )

    await prisma.user.update({
      where: { id: localUserId },
      data: { clerkId: clerkUser.id },
    })

    const { email } = userData
    console.log(`  [CLERK] Created ${email} → ${clerkUser.id}`)
  } catch (error) {
    const { email } = userData
    const clerkErrors =
      typeof error === 'object' && error !== null && 'errors' in error
        ? (error as { errors: { code: string }[] }).errors
        : []

    const isDuplicate =
      Array.isArray(clerkErrors) &&
      clerkErrors[0]?.code === 'form_identifier_exists'

    if (isDuplicate) {
      // Every local seed shares one Clerk dev instance, so a seed can ride its
      // rate limit. This lookup used to be the one Clerk
      // call outside a catch: a 429 escaped it, rejected the enclosing pmap,
      // and killed the whole seed before campaigns were ever created.
      try {
        const existing = await clerkThrottle(() =>
          clerk.users.getUserList({
            emailAddress: [email],
          }),
        )

        const clerkUser = existing.data[0]
        if (clerkUser) {
          await prisma.user.update({
            where: { id: localUserId },
            data: { clerkId: clerkUser.id },
          })
          console.log(`  [CLERK] Linked ${email} → ${clerkUser.id}`)
        }
      } catch (lookupError) {
        console.error(`  [CLERK] Failed to link ${email}:`, lookupError)
      }
    } else {
      console.error(`  [CLERK] Failed to sync ${email}:`, error)
    }
  }
}

const HOMER_EMAIL = 'HomerSimpson@gmail.com'

export const FIXED_EMAILS = new Set([
  ADMIN_EMAIL,
  CANDIDATE_EMAIL,
  SALES_USER.email,
  SERVE_USER.email,
  USER_W_NO_CAMPAIGN.email,
  HOMER_EMAIL,
])

// `clerk_id` is NOT NULL, but a seed has to insert the row before Clerk can be
// asked to create the identity: `ensureClerkUser` keys Clerk's `externalId` off
// the local id, so the local row comes first. Each seeded row therefore starts
// on a deterministic placeholder derived from its email, which `ensureClerkUser`
// overwrites with the real Clerk id once the identity exists. A re-seed finds
// the placeholder already there, so the column stays satisfied on update paths.
const seedClerkId = (email: string) =>
  `user_seed_${email.toLowerCase().replace(/[^a-z0-9]/g, '_')}`

const FIXED_USERS: Partial<User>[] = [
  ADMIN_USER,
  SALES_USER,
  CANDIDATE_USER,
  SERVE_USER,
  USER_W_NO_CAMPAIGN,
  {
    firstName: 'Homer',
    lastName: 'Simpson',
    email: HOMER_EMAIL,
    hasPassword: false,
  },
]

export default async function seedUsers(prisma: PrismaClient) {
  const adminUser = await prisma.user.upsert({
    where: { email: ADMIN_USER.email },
    create: {
      ...(ADMIN_USER as Prisma.UserCreateInput),
      clerkId: seedClerkId(ADMIN_USER.email!),
    },
    update: {
      password: ADMIN_USER.password,
      hasPassword: ADMIN_USER.hasPassword,
      firstName: ADMIN_USER.firstName,
      lastName: ADMIN_USER.lastName,
      name: ADMIN_USER.name,
      metaData: ADMIN_USER.metaData,
    },
  })

  const candidateUser = await prisma.user.upsert({
    where: { email: CANDIDATE_USER.email },
    create: {
      ...(CANDIDATE_USER as Prisma.UserCreateInput),
      clerkId: seedClerkId(CANDIDATE_USER.email!),
    },
    update: {
      password: CANDIDATE_USER.password,
      hasPassword: CANDIDATE_USER.hasPassword,
      firstName: CANDIDATE_USER.firstName,
      lastName: CANDIDATE_USER.lastName,
      name: CANDIDATE_USER.name,
    },
  })

  await ensureClerkUser(prisma, adminUser.id, {
    email: ADMIN_EMAIL,
    passwordDigest: adminUser.password!,
    firstName: ADMIN_FIRST_NAME,
    lastName: ADMIN_LAST_NAME,
  })

  await ensureClerkUser(prisma, candidateUser.id, {
    email: CANDIDATE_EMAIL,
    passwordDigest: candidateUser.password!,
    firstName: 'Test',
    lastName: 'Candidate',
  })

  const fakeUsers = new Array(NUM_USERS)

  for (let i = 0; i < NUM_USERS; i++) {
    const fake = userFactory(FIXED_USERS[i])
    fakeUsers[i] = { ...fake, clerkId: seedClerkId(fake.email) }
  }

  const createdUsers = await prisma.user.createManyAndReturn({
    data: fakeUsers,
    skipDuplicates: true,
  })

  console.log(
    `Created ${createdUsers.length} users (skipped ${fakeUsers.length - createdUsers.length} duplicates)`,
  )

  await pmap(
    createdUsers.filter((u) => u.password && u.firstName && u.lastName),
    (user) =>
      ensureClerkUser(prisma, user.id, {
        email: user.email,
        passwordDigest: user.password!,
        firstName: user.firstName!,
        lastName: user.lastName!,
      }),
  )

  const upsertedIds = new Set([adminUser.id, candidateUser.id])
  const allUsers = [
    adminUser,
    candidateUser,
    ...createdUsers.filter((u) => !upsertedIds.has(u.id)),
  ]

  return allUsers.filter((u) => u.email !== USER_W_NO_CAMPAIGN.email)
}
