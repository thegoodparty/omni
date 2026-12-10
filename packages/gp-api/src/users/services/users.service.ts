import {
  DEFAULT_PAGINATION_LIMIT,
  DEFAULT_PAGINATION_OFFSET,
  DEFAULT_SORT_BY,
  DEFAULT_SORT_ORDER,
} from '@/shared/constants/paginationOptions.consts'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'
import { EVENTS } from '@/vendors/segment/segment.types'
import { ClerkClient } from '@clerk/backend'
import {
  type ClerkBanStatus,
  type CrmEmailSync,
  IMPERSONATION_TARGET_BANNED_ERROR_CODE,
  type ListUsersPagination,
} from '@goodparty_org/contracts'
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Campaign, Prisma, User } from '../../generated/prisma'
import { isPrismaError } from 'src/prisma/util/prismaErrors.util'
import { addSeconds, subHours } from 'date-fns'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  PaginatedResults,
  WithOptional,
  WrapperType,
} from 'src/shared/types/utility.types'
import { AnalyticsService } from '../../analytics/analytics.service'
import {
  MarketingRevalidationService,
  PersonListing,
} from '../../personProfiles/services/marketing-revalidation.service'
import {
  normalizePersonName,
  toLowerAndTrim,
  trimMany,
} from '../../shared/util/strings.util'
import { StripeService } from '../../vendors/stripe/services/stripe.service'
import {
  CreateUserInputDto,
  SIGN_UP_MODE,
} from '../schemas/CreateUserInput.schema'
import { hashPassword } from '../util/passwords.util'
import {
  FIXTURE_USER_EMAIL_DOMAIN,
  FIXTURE_USER_EMAIL_PATTERN,
  FIXTURE_USER_EMAIL_PREFIX,
  isTestUser,
  TEST_USER_DOMAIN,
} from '../util/users.util'
import { APP_ROOT } from 'src/shared/util/appEnvironment.util'
import { CrmUsersService } from './crmUsers.service'
import { UserAvatarService } from './userAvatar.service'
import { recordClerkUserCounts } from '../util/clerkUsers.metrics'
import { clerkThrottle } from '@/vendors/clerk/util/clerkThrottle.util'
import { clerkCall } from '@/vendors/clerk/util/clerkCall.util'
import {
  CONTACT_UPLOAD_FILE_SELECT,
  ContactUploadFilesService,
} from '@/contactUploads/services/contactUploadFiles.service'

/** Result of resolving a gp-api Clerk user by email for impersonation actor.sub. */
export type ResolvedActorIdentity =
  | { source: 'clerk'; clerkId: string }
  | { source: 'email-fallback'; email: string }

const REGISTER_USER_CRM_FORM_ID = '37d98f01-7062-405f-b0d1-c95179057db1'

const CLERK_PAGE_SIZE = 500

// E2E runs mint ~900 users an hour against a dev Clerk instance capped at
// 50k. QA fixture users outlive a single run (eval judge sweeps,
// validate-feature approval waits), so they keep a full day.
const E2E_USER_MAX_AGE_HOURS = 3
const FIXTURE_USER_MAX_AGE_HOURS = 24

// The long-lived deploys: exactly one gp-api per Clerk instance.
const SWEEP_DEPLOY_ENVIRONMENTS = new Set(['dev', 'prod'])

const SIGN_IN_LINK_TTL_SECONDS = 3600

const DELETE_USER_TX_TIMEOUT_MS = 180_000

// Refusal shown to sales when an EO magic link targets an email that already
// belongs to a real, self-owned GoodParty login (password set or owns a
// campaign). Reusing such an account would hand an admin-initiated sign-in
// token to someone else's account.
export const EXISTING_ACCOUNT_MAGIC_LINK_ERROR =
  "This email already belongs to an existing GoodParty account and can't be sent an elected-official magic link."

@Injectable()
export class UsersService extends createPrismaBase(MODELS.User) {
  constructor(
    @Inject(forwardRef(() => AnalyticsService))
    private readonly analytics: WrapperType<AnalyticsService>,
    @Inject(forwardRef(() => CrmUsersService))
    private readonly crm: WrapperType<CrmUsersService>,
    @Inject(forwardRef(() => StripeService))
    private readonly stripeService: WrapperType<StripeService>,
    @Inject(CLERK_CLIENT_PROVIDER_TOKEN)
    private readonly clerkClient: ClerkClient,
    private readonly userAvatar: UserAvatarService,
    private readonly marketingRevalidation: MarketingRevalidationService,
    private readonly contactUploadFiles: ContactUploadFilesService,
  ) {
    super()
  }

  findUser(where: Prisma.UserWhereUniqueInput) {
    return this.findUnique({
      where,
    })
  }

  findUserByEmail(email: string) {
    return this.findFirst({
      where: { email: { equals: email, mode: Prisma.QueryMode.insensitive } },
    })
  }

  async findByCampaign(campaign: Campaign) {
    return this.findUser({ id: campaign.userId })
  }

  async findByCustomerId(customerId: string) {
    return this.findFirst({
      where: {
        metaData: {
          path: ['customerId'],
          equals: customerId,
        },
      },
    })
  }

  findUserByResetToken(email: string, token: string) {
    return this.findFirstOrThrow({
      where: {
        email: { equals: email, mode: Prisma.QueryMode.insensitive },
        passwordResetToken: token,
      },
    })
  }

  async updatePassword(
    userId: number,
    password: string,
    clearResetToken?: boolean,
  ) {
    return this.model.update({
      where: { id: userId },
      data: {
        // hash password
        password: await hashPassword(password),
        // clear reset token
        passwordResetToken: clearResetToken ? null : undefined,
      },
    })
  }

  setResetToken(userId: number, passwordResetToken: string) {
    return this.model.update({
      where: { id: userId },
      data: {
        passwordResetToken,
      },
    })
  }

  async createUser(
    userData: WithOptional<CreateUserInputDto, 'password' | 'phone'>,
  ): Promise<User> {
    const { signUpMode, allowTexts, ...restUserData } = userData
    const {
      password,
      firstName,
      lastName,
      zip,
      phone,
      name,
      email: unNormalizedEmail,
    } = restUserData
    const email = toLowerAndTrim(unNormalizedEmail)

    const hashedPassword = password ? await hashPassword(password) : null
    const existingUser = await this.findUserByEmail(email)
    if (existingUser) {
      throw new ConflictException('User with this email already exists')
    }

    const trimmed = trimMany({
      ...(phone ? { phone } : {}),
      ...(zip ? { zip } : {}),
    })

    const metaData = {
      textNotifications: allowTexts,
    }

    const normalizedFirstName = normalizePersonName(firstName)
    const normalizedLastName = normalizePersonName(lastName)

    const userDataToPersist = {
      ...restUserData,
      ...trimmed,
      email,
      firstName: normalizedFirstName,
      lastName: normalizedLastName,
      ...(hashedPassword ? { password: hashedPassword } : {}),
      hasPassword: !!hashedPassword,
      name: normalizePersonName(
        name?.trim() || `${normalizedFirstName} ${normalizedLastName}`,
      ),
      metaData,
    }

    const user = await this.model.create({
      data: userDataToPersist,
    })

    // We have to await this form post to ensure the user is created in CRM
    //  before we try to update the crm contact with the user id
    await this.crm.submitCrmForm(
      REGISTER_USER_CRM_FORM_ID,
      [
        {
          name: 'firstName',
          value: normalizedFirstName,
          objectTypeId: '0-1',
        },
        {
          name: 'lastName',
          value: normalizedLastName,
          objectTypeId: '0-1',
        },
        { name: 'email', value: email, objectTypeId: '0-1' },
        ...(phone
          ? [{ name: 'phone', value: phone, objectTypeId: '0-1' }]
          : []),
        ...(signUpMode
          ? [
              {
                name: 'facilitated_signup',
                value:
                  signUpMode === SIGN_UP_MODE.FACILITATED ? 'true' : 'false',
              },
            ]
          : []),
      ],
      'registerPage',
      'https://goodparty.org/sign-up',
    )

    await this.crm.trackUserUpdate(user.id)

    return user
  }

  // Ties the Clerk-provisioned signup to the visitor's HubSpot web session:
  // a Forms API submission carrying context.hutk is the only way HubSpot
  // grants web/paid original-source attribution to a contact that Segment
  // would otherwise create as "offline sources".
  async submitRegistrationCrmForm(user: User, hutk?: string) {
    const { firstName, lastName, email, phone } = user
    return this.crm.submitCrmForm(
      REGISTER_USER_CRM_FORM_ID,
      [
        ...(firstName
          ? [{ name: 'firstName', value: firstName, objectTypeId: '0-1' }]
          : []),
        ...(lastName
          ? [{ name: 'lastName', value: lastName, objectTypeId: '0-1' }]
          : []),
        { name: 'email', value: email, objectTypeId: '0-1' },
        ...(phone
          ? [{ name: 'phone', value: phone, objectTypeId: '0-1' }]
          : []),
      ],
      'registerPage',
      `${APP_ROOT}/sign-up`,
      hutk,
    )
  }

  async findOrProvisionByClerk(data: {
    clerkId: string
    email: string
    firstName: string
    lastName: string
    avatarUrl?: string
    phone?: string
  }): Promise<User | null> {
    const existingByClerkId = await this.findUser({
      clerkId: data.clerkId,
    })
    if (existingByClerkId) {
      const backfilled = await this.maybeBackfillPhone(
        existingByClerkId,
        data.phone,
      )
      return this.maybeIngestAvatar(backfilled, data.avatarUrl)
    }

    const existingByEmail = await this.findUserByEmail(data.email)
    if (existingByEmail) {
      // A concurrent provision of the same Clerk user may have created the
      // row between our two lookups — same clerkId is a match, not a rebind.
      if (existingByEmail.clerkId === data.clerkId) {
        const backfilled = await this.maybeBackfillPhone(
          existingByEmail,
          data.phone,
        )
        return this.maybeIngestAvatar(backfilled, data.avatarUrl)
      }
      if (existingByEmail.clerkId) {
        this.logger.warn(
          {
            userId: existingByEmail.id,
            existingClerkId: existingByEmail.clerkId,
            incomingClerkId: data.clerkId,
          },
          'Refused clerkId rebind: user already has a Clerk identity',
        )
        return null
      }
      const bound = await this.tryBindClerkId(existingByEmail.id, data.clerkId)
      if (!bound) return bound
      const backfilled = await this.maybeBackfillPhone(bound, data.phone)
      return this.maybeIngestAvatar(backfilled, data.avatarUrl)
    }

    const firstName = normalizePersonName(data.firstName)
    const lastName = normalizePersonName(data.lastName)

    try {
      const user = await this.model.create({
        data: {
          clerkId: data.clerkId,
          email: toLowerAndTrim(data.email),
          firstName,
          lastName,
          name: `${firstName} ${lastName}`.trim(),
          ...(data.phone ? { phone: data.phone } : {}),
        },
      })
      // Ingest after the insert, because the S3 key is scoped by user id.
      const withAvatar = await this.maybeIngestAvatar(user, data.avatarUrl)
      this.logger.info(
        { userId: user.id, clerkId: data.clerkId },
        'Created new user from Clerk',
      )
      return withAvatar
    } catch (err) {
      if (isPrismaError(err, 'P2002')) {
        return this.resolveAfterP2002(data)
      }
      throw err
    }
  }

  // The sign-up form's phone reaches us through Clerk, so it only lands on
  // the row the first authenticated request provisions. Every other path
  // here resolves a row that already existed (an email/magic-link account
  // that later signed up, a re-provision after a failed first call), and
  // those would otherwise never get the number. Blank-only: a phone the
  // user edited in their profile outranks whatever sign-up captured.
  private async maybeBackfillPhone(
    user: User,
    phone: string | undefined,
  ): Promise<User> {
    if (!phone || user.phone) return user

    // Both flavours of blank, matching maybeIngestAvatar below: the guard
    // above treats '' as empty, so a null-only predicate would match no rows
    // for a legacy '' row and drop the number without saying so.
    const updated = await this.model.updateMany({
      where: { id: user.id, OR: [{ phone: null }, { phone: '' }] },
      data: { phone },
    })
    return updated.count > 0 ? { ...user, phone } : user
  }

  // Every provisioning path funnels through here because they share one
  // subtle invariant: the row may already hold a picture the user uploaded
  // themselves via POST /v1/users/me/upload-image, and a Clerk-hosted image
  // must never overwrite it. Two traps this centralises — read the STORED
  // avatar rather than trusting user.avatar, which can predate a self-upload
  // that landed after the caller loaded the row; and treat '' as empty, which
  // is what most legacy rows hold.
  //
  // Safe to call from the every-sign-in fast path: Clerk reports no image for
  // the vast majority of users, so avatarUrl is undefined and this returns
  // before issuing any query. That is what lets a picture added to Clerk
  // after the backfill ran still land, without a perpetual re-run.
  private async maybeIngestAvatar(
    user: User,
    avatarUrl: string | undefined,
  ): Promise<User> {
    if (!avatarUrl) return user

    const stored = await this.model.findUnique({
      where: { id: user.id },
      select: { avatar: true },
    })
    if (stored?.avatar) return user

    const avatar = await this.userAvatar.ingestFromUrl(user.id, avatarUrl)
    if (!avatar) return user

    // Filtered on "still empty" so a self-upload that landed between the read
    // above and here still wins.
    const written = await this.model.updateMany({
      where: { id: user.id, OR: [{ avatar: null }, { avatar: '' }] },
      data: { avatar },
    })
    if (written.count > 0) user.avatar = avatar
    return user
  }

  private async tryBindClerkId(
    userId: number,
    clerkId: string,
  ): Promise<User | null> {
    const updated = await this.model.updateMany({
      where: { id: userId, clerkId: null },
      data: { clerkId },
    })
    if (updated.count === 0) {
      const refetched = await this.findUser({ id: userId })
      if (refetched?.clerkId === clerkId) return refetched
      this.logger.warn(
        { userId, incomingClerkId: clerkId },
        'Refused clerkId rebind: concurrent writer set clerkId first',
      )
      return null
    }
    this.logger.info(
      { userId, clerkId },
      'Linking legacy user to Clerk account',
    )
    return this.findUser({ id: userId })
  }

  private async resolveAfterP2002(data: {
    clerkId: string
    email: string
    avatarUrl?: string
    phone?: string
  }): Promise<User | null> {
    this.logger.debug(
      { clerkId: data.clerkId },
      'Concurrent provisioning detected, fetching existing user',
    )
    const byClerkId = await this.findUser({
      clerkId: data.clerkId,
    })
    if (byClerkId) {
      const backfilled = await this.maybeBackfillPhone(byClerkId, data.phone)
      return this.maybeIngestAvatar(backfilled, data.avatarUrl)
    }

    const byEmail = await this.findUserByEmail(data.email)
    if (!byEmail) {
      this.logger.error(
        { clerkId: data.clerkId, email: data.email },
        'P2002 race but user not found by clerkId or email',
      )
      return null
    }
    if (byEmail.clerkId && byEmail.clerkId !== data.clerkId) {
      this.logger.warn(
        {
          userId: byEmail.id,
          existingClerkId: byEmail.clerkId,
          incomingClerkId: data.clerkId,
        },
        'P2002 race: email match has different clerkId, refusing rebind',
      )
      return null
    }
    if (!byEmail.clerkId) {
      const bound = await this.tryBindClerkId(byEmail.id, data.clerkId)
      if (!bound) return bound
      const backfilled = await this.maybeBackfillPhone(bound, data.phone)
      return this.maybeIngestAvatar(backfilled, data.avatarUrl)
    }
    const backfilled = await this.maybeBackfillPhone(byEmail, data.phone)
    return this.maybeIngestAvatar(backfilled, data.avatarUrl)
  }

  async updateUser(where: Prisma.UserWhereUniqueInput, data: Partial<User>) {
    let previousName: Pick<User, 'firstName' | 'lastName'> | undefined
    const updated = await this.optimisticLockingUpdate(
      { where },
      (existing) => {
        previousName = {
          firstName: existing.firstName,
          lastName: existing.lastName,
        }
        const { metaData: incomingMetaData, ...rawFields } = data
        const fields = {
          ...rawFields,
          ...(rawFields.firstName
            ? { firstName: normalizePersonName(rawFields.firstName) }
            : {}),
          ...(rawFields.lastName
            ? { lastName: normalizePersonName(rawFields.lastName) }
            : {}),
          ...(rawFields.name
            ? { name: normalizePersonName(rawFields.name) }
            : {}),
        }
        const firstName =
          fields.firstName !== undefined ? fields.firstName : existing.firstName
        const lastName =
          fields.lastName !== undefined ? fields.lastName : existing.lastName
        // `name` is what most surfaces render, so a first/last change that
        // leaves it alone would keep showing the old full name.
        if (
          rawFields.name === undefined &&
          (firstName !== existing.firstName || lastName !== existing.lastName)
        ) {
          fields.name = `${firstName ?? ''} ${lastName ?? ''}`.trim()
        }
        if (incomingMetaData === undefined) {
          return fields
        }
        return {
          ...fields,
          metaData: {
            ...(existing.metaData ?? {}),
            ...(incomingMetaData ?? {}),
          },
        }
      },
    )

    // gp-api owns the name; Clerk keeps a copy for its own UI and emails.
    // A failed copy must not fail the save, since every product surface and
    // the data pipeline read gp-api.
    const { clerkId } = updated
    if (
      clerkId &&
      previousName &&
      (updated.firstName !== previousName.firstName ||
        updated.lastName !== previousName.lastName)
    ) {
      try {
        await clerkCall('users.updateUser', { 'user.id': updated.id }, () =>
          this.clerkClient.users.updateUser(clerkId, {
            firstName: updated.firstName ?? '',
            lastName: updated.lastName ?? '',
          }),
        )
      } catch (err) {
        this.logger.error(
          { err, userId: updated.id, clerkId },
          'Failed to copy name change to Clerk',
        )
      }
    }

    return updated
  }

  // The only way a user changes their own User.email: they verify the new
  // address in Clerk, and the webapp asks us to copy Clerk's verified primary
  // across. Nothing from the request body is trusted.
  async syncEmailFromClerk(user: User): Promise<User> {
    if (!user.clerkId) return user
    const { clerkId } = user
    const clerkUser = await clerkCall(
      'users.getUser',
      { 'clerk.user_id': clerkId },
      () => this.clerkClient.users.getUser(clerkId),
    ).catch((err: unknown) => {
      this.logger.error({ err, userId: user.id }, 'Failed to read Clerk user')
      throw new BadGatewayException('Failed to read Clerk user')
    })
    // Verified primary only. The dev Clerk instance skips verification at
    // sign-up, so there an unverified primary is normal and must not count.
    const primary = clerkUser.primaryEmailAddress
    if (primary?.verification?.status !== 'verified') return user
    const email = toLowerAndTrim(primary.emailAddress)
    if (email === user.email) return user

    const holder = await this.findUserByEmail(email)
    if (holder && holder.id !== user.id) {
      throw new ConflictException('Email belongs to another account')
    }
    try {
      const updated = await this.model.update({
        where: { id: user.id },
        data: { email },
      })
      this.logger.info({ userId: user.id }, 'Copied verified email from Clerk')
      return updated
    } catch (err) {
      if (isPrismaError(err, 'P2002')) {
        throw new ConflictException('Email belongs to another account')
      }
      throw err
    }
  }

  // Staff path (gp-admin). Clerk moves first: if the DB write then fails,
  // the webapp's sync-email call copies Clerk's verified primary across on
  // the user's next visit, so the two can't stay split. The old address
  // stays on the Clerk user as a secondary so an OAuth link to it survives.
  async changeEmailAsStaff(
    id: number,
    rawEmail: string,
  ): Promise<{ user: User; crm: CrmEmailSync }> {
    const user = await this.findUser({ id })
    if (!user) throw new NotFoundException('User not found')
    const email = toLowerAndTrim(rawEmail)
    if (email === toLowerAndTrim(user.email)) {
      throw new BadRequestException('That is already the user’s email')
    }

    const holder = await this.findUserByEmail(email)
    if (holder && holder.id !== user.id) {
      throw new ConflictException(`Email belongs to user ${holder.id}`)
    }

    const { clerkId } = user
    if (clerkId) {
      await this.moveClerkPrimaryEmail(user.id, clerkId, email)
    }

    const updated = await this.model.update({
      where: { id: user.id },
      data: { email },
    })
    this.logger.info({ userId: user.id }, 'Staff changed user email')
    const crm = await this.crm.syncContactEmail(updated, user.email)
    return { user: updated, crm }
  }

  private async moveClerkPrimaryEmail(
    userId: number,
    clerkId: string,
    email: string,
  ) {
    const attrs = { 'user.id': userId, 'clerk.user_id': clerkId }
    const translate = (message: string) => (err: Error) => {
      this.logger.error({ err, userId, clerkId }, message)
      throw new BadGatewayException(message)
    }

    const { data: holders } = await clerkCall('users.getUserList', attrs, () =>
      this.clerkClient.users.getUserList({ emailAddress: [email] }),
    ).catch(translate('Failed to look up the email in Clerk'))
    const otherHolder = holders.find((holder) => holder.id !== clerkId)
    if (otherHolder) {
      throw new ConflictException(
        `Email belongs to another Clerk account (${otherHolder.id})`,
      )
    }

    const existing = holders
      .find((holder) => holder.id === clerkId)
      ?.emailAddresses.find(
        (address) => toLowerAndTrim(address.emailAddress) === email,
      )
    await clerkCall('emailAddresses.setPrimary', attrs, () =>
      existing
        ? this.clerkClient.emailAddresses.updateEmailAddress(existing.id, {
            verified: true,
            primary: true,
          })
        : this.clerkClient.emailAddresses.createEmailAddress({
            userId: clerkId,
            emailAddress: email,
            verified: true,
            primary: true,
          }),
    ).catch(translate('Failed to set the email in Clerk'))
  }

  // The id currently tracked for the user's open Pro checkout, re-read from
  // the row rather than from a user object fetched earlier in the request: a
  // caller that lost the compare-and-swap has to tell a rival checkout from
  // its own cleanup, and only the stored value says which.
  async getCheckoutSessionId(userId: number): Promise<string | null> {
    const user = await this.model.findUnique({
      where: { id: userId },
      select: { metaData: true },
    })
    return user?.metaData?.checkoutSessionId ?? null
  }

  // Atomic compare-and-swap on the single tracked checkout session id: the
  // write only lands when the stored id still matches what the caller read,
  // so concurrent checkout creations and expiry webhooks can't clobber each
  // other's session tracking. Raw SQL because a conditional single-key JSON
  // update can't be expressed as a Prisma merge.
  //
  // It bumps updated_at because that is the version patchUserMetaData and
  // updateUser lock on. Without the bump, a whole-object metadata write that
  // read the row before this swap still commits after it and puts the old id
  // back.
  async compareAndSwapCheckoutSessionId(
    userId: number,
    expectedSessionId: string | null,
    nextSessionId: string | null,
  ): Promise<boolean> {
    const updatedCount = await this.client.$executeRaw`
      UPDATE "user"
      SET
        meta_data = jsonb_set(
          COALESCE(meta_data, '{}'::jsonb),
          '{checkoutSessionId}',
          COALESCE(to_jsonb(${nextSessionId}::text), 'null'::jsonb)
        ),
        updated_at = NOW()
      WHERE id = ${userId}
        AND meta_data->>'checkoutSessionId'
          IS NOT DISTINCT FROM ${expectedSessionId}::text
    `
    return updatedCount === 1
  }

  // Set-if-absent CAS on the Stripe customerId: the write lands only when no
  // customerId is stored yet, so concurrent first-time card-vault requests can
  // never each persist a different customer. Raw SQL because a conditional
  // single-key JSON write can't be expressed as a Prisma merge (mirrors
  // compareAndSwapCheckoutSessionId).
  async setCustomerIdIfAbsent(
    userId: number,
    customerId: string,
  ): Promise<boolean> {
    const updatedCount = await this.client.$executeRaw`
      UPDATE "user"
      SET
        meta_data = jsonb_set(
          COALESCE(meta_data, '{}'::jsonb),
          '{customerId}',
          to_jsonb(${customerId}::text)
        ),
        updated_at = NOW()
      WHERE id = ${userId}
        AND meta_data->>'customerId' IS NULL
    `
    return updatedCount === 1
  }

  async patchUserMetaData(
    userId: number,
    newMetaData: PrismaJson.UserMetaData,
  ) {
    const updatedUser = await this.optimisticLockingUpdate(
      { where: { id: userId } },
      (user) => {
        this.logger.info(
          { data: user.metaData ?? {} },
          `User ${user.id} metadata pre-update: `,
        )
        return {
          metaData: { ...(user.metaData ?? {}), ...(newMetaData ?? {}) },
        }
      },
    )
    this.logger.info(
      { data: updatedUser.metaData ?? {} },
      `User ${updatedUser.id} metadata post-update: `,
    )

    return updatedUser
  }

  async deleteUser(id: number, initiatedByUserId: number) {
    const user = await this.model.findUnique({
      where: { id },
      include: {
        campaigns: true,
        personProfile: { select: { publishedAt: true, deletedAt: true } },
      },
    })

    // Every campaign, not only the first: a user with more than one campaign
    // can hold the Pro subscription on any of them, and one left uncanceled
    // keeps charging a customer whose account no longer exists.
    const subscriptionIds = [
      ...new Set(
        (user?.campaigns ?? [])
          .map(({ details }) => details?.subscriptionId)
          .filter((subscriptionId): subscriptionId is string =>
            Boolean(subscriptionId),
          ),
      ),
    ]

    await this.client.$transaction(
      async (tx) => {
        // The delete goes first so a cascade the DB refuses (a Restrict FK —
        // UserAgendaUpload has one) is rejected before Clerk or Stripe is
        // touched at all, leaving a user who cannot be deleted with both an
        // identity and a subscription rather than neither.
        const uploadFiles = await tx.contactUpload.findMany({
          where: { organization: { ownerId: id } },
          select: CONTACT_UPLOAD_FILE_SELECT,
        })
        await tx.user.delete({ where: { id } })
        this.logger.info({ userId: id }, 'User deleted from database')

        // Cancelling before the commit, rather than after it, is the
        // money-critical ordering. Campaign cascade-deletes with the user and
        // details.subscriptionId is the only record we keep of the
        // subscription, so a cancel that runs after the commit has no row to
        // be retried from and no row for the resulting
        // customer.subscription.deleted webhook to resolve. Gating the commit
        // on the cancel makes the failure modes "billing stopped, data still
        // here" or "nothing happened" — never "data gone, billing live".
        //
        // Anything thrown here means billing may still be live, so it must
        // abort the deletion: cancelSubscription already reports the outcomes
        // that prove cancellation is moot (a subscription Stripe has no
        // record of, one canceled out of band mid-flight) as success, and an
        // outage is not evidence that a subscription stopped. A loop that
        // throws part-way through has canceled a subset, which is the safe
        // direction — the retry re-cancels idempotently.
        for (const subscriptionId of subscriptionIds) {
          try {
            await this.stripeService.cancelSubscription(subscriptionId)
          } catch (err) {
            this.logger.error(
              { err, userId: id, subscriptionId },
              'Aborting account deletion: subscription may still be billable',
            )
            throw err
          }
        }

        // The uploads bucket is versioned and nothing in it expires, so the
        // owned orgs' files go here or never: after the commit no row is left
        // to name them. A failure rolls the delete back for a retry.
        await this.contactUploadFiles.deleteFiles(uploadFiles)

        // Clerk goes last because it is the one step nothing can undo, and a
        // rolled-back deletion restores the user row with its old clerkId:
        // findOrProvisionByClerk refuses to rebind a row that already carries
        // a Clerk identity, so a fresh Clerk sign-up under the same email
        // could never reach that row again. Destroying the login before
        // billing is provably stopped therefore risks a user who can neither
        // sign in nor stop being charged, which is why the Stripe loop runs
        // first. A Clerk failure costs the subscription instead, and the
        // subscription can be bought again.
        if (user?.clerkId) {
          try {
            await this.clerkClient.users.deleteUser(user.clerkId)
            this.logger.info(
              { userId: id, clerkId: user.clerkId },
              'User deleted from Clerk',
            )
          } catch (error) {
            this.logger.error(
              { error },
              `Failed to delete Clerk user ${user.clerkId} during account deletion`,
            )
            throw new BadGatewayException(
              `Failed to delete Clerk user during account deletion`,
            )
          }
        }
      },
      // Two external calls run inside this transaction by design, so the
      // budget must absorb both. What it is really sized against is the one
      // window that costs something: a timeout firing between Clerk's success
      // and the commit strands the login the same way a reversed order would,
      // so the budget is far wider than Stripe's and Clerk's own latencies
      // need. The locks are confined to the rows of the one user being
      // deleted.
      { timeout: DELETE_USER_TX_TIMEOUT_MS },
    )

    // The delete cascades the person_profile overlay away, so the public
    // /people page must be re-rendered as unclaimed — without this the
    // marketing site keeps serving the deleted owner's content from ISR cache
    // until the page's own revalidate window expires. Best-effort by the
    // service's contract; never throws.
    if (user?.personId) {
      const profile = user.personProfile
      await this.marketingRevalidation.revalidatePerson(user.personId, [
        ...(profile?.publishedAt && !profile.deletedAt
          ? [PersonListing.published]
          : []),
        ...(profile?.deletedAt ? [PersonListing.unlisted] : []),
      ])
    }

    await this.trackUserDeletion(id, initiatedByUserId, user)
  }

  private async trackUserDeletion(
    id: number,
    initiatedByUserId: number,
    user: Prisma.UserGetPayload<{ include: { campaigns: true } }> | null,
  ) {
    const isSelf = initiatedByUserId === id
    // Prisma JSON column typed as JsonValue — requires prisma-json-types-generator to narrow
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const metaData = user?.metaData as PrismaJson.UserMetaData | null
    const userContext = {
      email: user?.email,
      hubspotId: metaData?.hubspotId as string | undefined,
    }
    const trackingEvent = EVENTS.Account.UserDeleted
    const trackingProperties = {
      clerkId: user?.clerkId,
      hadActiveCampaign: (user?.campaigns?.length ?? 0) > 0,
      initiatedBy: isSelf ? 'self' : 'admin',
      ...(!isSelf && { initiatedByUserId }),
    }

    try {
      await this.analytics.track(
        id,
        trackingEvent,
        trackingProperties,
        userContext,
      )
    } catch (error) {
      this.logger.error(
        { error, trackingEvent, trackingProperties },
        'Failed to track user deletion event',
      )
    }
  }

  /** Resolves gp-api Clerk user id by email, or signals email fallback when no user exists. */
  async resolveClerkIdByEmail(email: string): Promise<ResolvedActorIdentity> {
    const result = await this.clerkClient.users.getUserList({
      emailAddress: [email],
      limit: 1,
    })
    const clerkId = result.data[0]?.id
    return clerkId
      ? { source: 'clerk', clerkId }
      : { source: 'email-fallback', email }
  }

  async impersonateUser(userId: number, actorClerkId: string) {
    const user = await this.findUser({ id: userId })
    if (!user?.clerkId) {
      throw new BadRequestException('User does not have an associated Clerk ID')
    }
    if (await this.readClerkBanned(user.clerkId, user.id)) {
      throw new ConflictException({
        message:
          'Clerk has this account banned, so it refuses the impersonation ' +
          'session. Unban the account in the Clerk dashboard, then retry.',
        errorCode: IMPERSONATION_TARGET_BANNED_ERROR_CODE,
      })
    }
    try {
      const { token } = await this.clerkClient.actorTokens.create({
        userId: user.clerkId,
        actor: { sub: actorClerkId },
        expiresInSeconds: 3600,
      })
      if (!token) {
        throw new BadGatewayException('Clerk did not return an actor token')
      }
      return { token }
    } catch (err) {
      this.logger.error(
        {
          err,
          userId,
          targetClerkId: user.clerkId,
          actorClerkId,
          clerkStatus:
            err instanceof Error
              ? (err as Error & { status?: unknown }).status
              : undefined,
          clerkErrors:
            err instanceof Error
              ? (err as Error & { errors?: unknown }).errors
              : undefined,
          clerkMessage: err instanceof Error ? err.message : String(err),
        },
        'Failed to create Clerk impersonation token',
      )
      throw new BadGatewayException('Failed to create impersonation token')
    }
  }

  async getClerkBanStatus(userId: number): Promise<ClerkBanStatus> {
    const user = await this.findUniqueOrThrow({ where: { id: userId } })
    if (!user.clerkId) {
      throw new BadRequestException('User does not have an associated Clerk ID')
    }
    return { banned: await this.readClerkBanned(user.clerkId, user.id) }
  }

  private async readClerkBanned(
    clerkId: string,
    userId: number,
  ): Promise<boolean> {
    try {
      const clerkUser = await this.clerkClient.users.getUser(clerkId)
      return clerkUser.banned
    } catch (err) {
      this.logger.error(
        { err, userId, targetClerkId: clerkId },
        'Failed to read Clerk user',
      )
      throw new BadGatewayException('Failed to read the user from Clerk')
    }
  }

  /**
   * Mints a single-use Clerk sign-in token for an existing user so an admin can
   * hand the account's real owner a way back in. Not impersonation: no actor
   * claim is embedded, so the redeemed session is the user's own.
   */
  async createSignInLink(userId: number) {
    const user = await this.findUser({ id: userId })
    if (!user?.clerkId) {
      throw new BadRequestException('User does not have an associated Clerk ID')
    }
    // Deliberately skips assertReusableForMagicLink's passwordless gate: this
    // link is issued to the account's real owner, so an account the person
    // already controls is the expected case here, not a takeover risk.
    const expiresInSeconds = SIGN_IN_LINK_TTL_SECONDS
    try {
      const { token } = await this.clerkClient.signInTokens.createSignInToken({
        userId: user.clerkId,
        expiresInSeconds,
      })
      if (!token) {
        throw new BadGatewayException('Clerk did not return a sign-in token')
      }
      return {
        token,
        clerkId: user.clerkId,
        expiresAt: addSeconds(new Date(), expiresInSeconds).toISOString(),
      }
    } catch (err) {
      this.logger.error(
        {
          err,
          userId,
          targetClerkId: user.clerkId,
          clerkStatus:
            err instanceof Error
              ? (err as Error & { status?: unknown }).status
              : undefined,
          clerkErrors:
            err instanceof Error
              ? (err as Error & { errors?: unknown }).errors
              : undefined,
          clerkMessage: err instanceof Error ? err.message : String(err),
        },
        'Failed to create Clerk sign-in token',
      )
      throw new BadGatewayException('Failed to create sign-in link')
    }
  }

  /**
   * Provisions a passwordless Clerk identity + local user for a sales-sent EO
   * magic link and mints a single-use sign-in token. Idempotent on email:
   * reuses an existing Clerk user / local user when present, so returning leads
   * don't get a duplicate identity. The token is redeemed by the webapp via
   * Clerk's `ticket` sign-in strategy.
   */
  // A magic-link sign-in may only be minted for a fresh EO lead (or a stranded
  // partial-create), never a real account: any assigned role (admin, sales,
  // candidate, …), campaign ownership, or an onboarded elected office marks a
  // real account and is refused. A new lead and a stranded partial-create have
  // roles: [], no campaign, and no completed onboarding, so this never blocks
  // legitimate provisioning (incl. admin retries).
  private async assertReusableForMagicLink(user: User): Promise<void> {
    if (user.roles.length > 0) {
      throw new ConflictException(EXISTING_ACCOUNT_MAGIC_LINK_ERROR)
    }
    const campaignCount = await this.client.campaign.count({
      where: { userId: user.id },
    })
    if (campaignCount > 0) {
      throw new ConflictException(EXISTING_ACCOUNT_MAGIC_LINK_ERROR)
    }

    // A Serve (elected-official) account owns an Organization, not a Campaign,
    // so the campaign check alone misses it. Scoped to a completed onboarding
    // because this very flow creates the lead's Organization + ElectedOffice —
    // plain ownership would refuse every legitimate admin retry.
    const establishedOfficeCount = await this.client.organization.count({
      where: {
        ownerId: user.id,
        electedOffice: { onboardingCompletedAt: { not: null } },
      },
    })
    if (establishedOfficeCount > 0) {
      throw new ConflictException(EXISTING_ACCOUNT_MAGIC_LINK_ERROR)
    }
  }

  async provisionMagicLinkUser(data: {
    email: string
    firstName: string
    lastName: string
    expiresInSeconds?: number
  }): Promise<{ user: User; token: string; clerkId: string }> {
    const email = toLowerAndTrim(data.email)

    // Reject the magic link for any account the person actually controls. A
    // password, an OAuth/SSO identity (e.g. Google), a TOTP/2FA authenticator,
    // backup codes, or a linked web3 wallet all mean the person can already
    // authenticate, so reusing the account would hand an admin-initiated sign-in
    // token to someone else. Only a bare passwordless email identity with none
    // of these is reusable.
    const assertReusablePasswordless = async (id: string): Promise<void> => {
      const clerkUser = await this.clerkClient.users.getUser(id)
      const controlsAccount =
        clerkUser.passwordEnabled ||
        clerkUser.totpEnabled ||
        clerkUser.backupCodeEnabled ||
        (clerkUser.externalAccounts?.length ?? 0) > 0 ||
        (clerkUser.web3Wallets?.length ?? 0) > 0
      if (controlsAccount) {
        throw new ConflictException(EXISTING_ACCOUNT_MAGIC_LINK_ERROR)
      }
    }

    // Gate the pre-existing email-matched row BEFORE minting or binding any
    // Clerk identity: otherwise findOrProvisionByClerk would bind the fresh
    // Clerk id onto that row (tryBindClerkId) before we could reject it, leaving
    // a foreign clerkId stamped on e.g. a staff/admin account. Re-checked on the
    // resolved user below to cover a row created concurrently.
    const existingLocal = await this.findUserByEmail(email)
    if (existingLocal) {
      await this.assertReusableForMagicLink(existingLocal)
    }

    let clerkId: string
    const existing = await this.resolveClerkIdByEmail(email)
    if (existing.source === 'clerk') {
      clerkId = existing.clerkId
      await assertReusablePasswordless(clerkId)
    } else {
      try {
        const created = await this.clerkClient.users.createUser({
          emailAddress: [email],
          firstName: data.firstName,
          lastName: data.lastName,
          skipPasswordRequirement: true,
        })
        clerkId = created.id
      } catch (err) {
        // Two concurrent magic-link requests for the same email both miss the
        // lookup above and race on createUser; the loser gets Clerk's 422
        // form_identifier_exists. Re-resolve the identity the winner just
        // created and reuse it (under the same gates) instead of surfacing an
        // unhandled 422.
        const clerkStatus =
          err instanceof Error
            ? (err as Error & { status?: unknown }).status
            : undefined
        const clerkErrors =
          err instanceof Error
            ? (err as Error & { errors?: { code?: string }[] }).errors
            : undefined
        const isDuplicateIdentity =
          clerkStatus === 422 &&
          Array.isArray(clerkErrors) &&
          clerkErrors.some((e) => e?.code === 'form_identifier_exists')
        if (!isDuplicateIdentity) {
          throw err
        }
        const raced = await this.resolveClerkIdByEmail(email)
        if (raced.source !== 'clerk') {
          throw err
        }
        clerkId = raced.clerkId
        await assertReusablePasswordless(clerkId)
      }
    }

    const user = await this.findOrProvisionByClerk({
      clerkId,
      email,
      firstName: data.firstName,
      lastName: data.lastName,
    })
    if (!user) {
      throw new ConflictException(
        'This email is already linked to a different Clerk identity',
      )
    }

    // Checked on the RESOLVED user: findOrProvisionByClerk can return a
    // pre-existing clerkId-null local row matched by email (the takeover
    // target), not only the just-created lead.
    await this.assertReusableForMagicLink(user)

    const signInToken = await this.clerkClient.signInTokens.createSignInToken({
      userId: clerkId,
      // Sales-sent invites are not redeemed immediately — give the lead a week.
      expiresInSeconds: data.expiresInSeconds ?? 60 * 60 * 24 * 7,
    })
    if (!signInToken.token) {
      throw new BadGatewayException('Clerk did not return a sign-in token')
    }

    return { user, token: signInToken.token, clerkId }
  }

  async flushLastVisited(
    userId: number,
    pendingLastVisitedMs: number,
    sessionTimeoutMs: number,
  ) {
    // Update lastVisited to the max of existing and pending; increment sessionCount if a new session
    return this.client.$executeRaw`
      UPDATE "user" u
      SET
        meta_data = jsonb_set(
          jsonb_set(
            COALESCE(u.meta_data, '{}'::jsonb),
            '{lastVisited}',
            to_jsonb(GREATEST(
              COALESCE((u.meta_data->>'lastVisited')::bigint, 0),
              ${pendingLastVisitedMs}::bigint
            )),
            true
          ),
          '{sessionCount}',
          to_jsonb(
            CASE
              WHEN COALESCE((u.meta_data->>'lastVisited')::bigint, 0) + ${sessionTimeoutMs}::bigint < ${pendingLastVisitedMs}::bigint
                THEN COALESCE((u.meta_data->>'sessionCount')::bigint, 0) + 1
              ELSE COALESCE((u.meta_data->>'sessionCount')::bigint, 0)
            END
          ),
          true
        ),
        updated_at = NOW()
      WHERE u.id = ${userId}
    `
  }

  async listUsers({
    offset: skip = DEFAULT_PAGINATION_OFFSET,
    limit = DEFAULT_PAGINATION_LIMIT,
    sortBy = DEFAULT_SORT_BY,
    sortOrder = DEFAULT_SORT_ORDER,
    firstName,
    lastName,
    email,
    isPro,
  }: ListUsersPagination): Promise<PaginatedResults<User>> {
    const where: Prisma.UserWhereInput = {
      ...(firstName
        ? {
            firstName: {
              contains: firstName,
              mode: Prisma.QueryMode.insensitive,
            },
          }
        : {}),
      ...(lastName
        ? {
            lastName: {
              contains: lastName,
              mode: Prisma.QueryMode.insensitive,
            },
          }
        : {}),
      ...(email
        ? { email: { contains: email, mode: Prisma.QueryMode.insensitive } }
        : {}),
      ...(isPro === true ? { campaigns: { some: { isPro: true } } } : {}),
      ...(isPro === false ? { campaigns: { none: { isPro: true } } } : {}),
    }

    const data = await this.model.findMany({
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      where,
    })

    return {
      data,
      meta: {
        total: await this.model.count({ where }),
        offset: skip,
        limit,
      },
    }
  }

  /**
   * Hourly sweep of stale e2e and fixture users: the testUserSweep
   * schedule's worker (src/jobs/jobs.registry.ts).
   *
   * Runs only on the long-lived dev and prod deploys. Every ephemeral
   * PR-preview stack and every local gp-api holds the same dev Clerk secret,
   * so ungated this had one full-catalog sweep per open PR firing on the same
   * instant against a single shared 100 req/10s Backend API budget. Clerk
   * answers that with 429s, which gp-api surfaces as bare 401s on e2e setup.
   * Allowlisted rather than `!== 'preview'` so an absent or unexpected value
   * fails closed: a skipped sweep is recoverable, a stampede is not.
   *
   * One job, not one per user: the Clerk calls go through this task's
   * share of that budget (clerkThrottle), which assumes jobs add no Clerk
   * demand.
   */
  async sweepTestUsers(signal?: AbortSignal) {
    const environment = process.env.OTEL_SERVICE_ENVIRONMENT ?? ''
    if (!SWEEP_DEPLOY_ENVIRONMENTS.has(environment)) {
      return
    }

    await this.reportClerkUserCounts()
    await this.deleteTestUsers(signal)
  }

  /**
   * Records how full the deploy's Clerk instance is, for the
   * `clerk-dev-user-cap-headroom` Grafana alert. Counted before the sweep
   * deletes anything, so the reading is the hour's high-water mark rather
   * than what the sweep leaves behind. Two `/users/count` calls an hour,
   * through the same throttle as the sweep, so it barely touches the shared
   * Backend API budget.
   */
  async reportClerkUserCounts() {
    try {
      const total = await clerkThrottle(() => this.clerkClient.users.getCount())
      const testDomain = await clerkThrottle(() =>
        this.clerkClient.users.getCount({ query: TEST_USER_DOMAIN }),
      )
      recordClerkUserCounts({ total, testDomain })
      this.logger.info({ total, testDomain }, 'Clerk instance user count')
    } catch (err) {
      this.logger.error({ err }, 'Failed to count Clerk users')
    }
  }

  /**
   * Deletes e2e test users older than {@link E2E_USER_MAX_AGE_HOURS} and QA
   * fixture users older than {@link FIXTURE_USER_MAX_AGE_HOURS}, from both
   * the postgres db and Clerk. Scheduled by {@link sweepTestUsers}, which
   * owns the environment gate. A shutdown stops it between users; the
   * retry starts over, and finds only what is left.
   */
  async deleteTestUsers(signal?: AbortSignal) {
    try {
      const now = new Date()
      const e2eCutoff = subHours(now, E2E_USER_MAX_AGE_HOURS)
      const fixtureCutoff = subHours(now, FIXTURE_USER_MAX_AGE_HOURS)

      // 1. Delete DB users. The SQL clauses only prefilter candidates; the
      // isTestUser pass is what makes the fixture match exact (qa-<uuid>
      // only), so a real staff alias like qa-team@goodparty.org survives.
      const candidates = await this.model.findMany({
        where: {
          OR: [
            {
              email: { endsWith: TEST_USER_DOMAIN },
              createdAt: { lt: e2eCutoff },
            },
            {
              email: {
                startsWith: FIXTURE_USER_EMAIL_PREFIX,
                endsWith: FIXTURE_USER_EMAIL_DOMAIN,
              },
              createdAt: { lt: fixtureCutoff },
            },
          ],
        },
        select: { id: true, email: true },
      })
      const dbUsers = candidates.filter((user) =>
        isTestUser({ email: user.email }),
      )

      let dbDeleted = 0
      for (const dbUser of dbUsers) {
        signal?.throwIfAborted()
        try {
          await this.contactUploadFiles.deleteFiles(
            await this.client.contactUpload.findMany({
              where: { organization: { ownerId: dbUser.id } },
              select: CONTACT_UPLOAD_FILE_SELECT,
            }),
          )
          await this.model.delete({ where: { id: dbUser.id } })
          dbDeleted++
          this.logger.info({ userId: dbUser.id }, 'Deleted DB test user')
        } catch (err) {
          this.logger.error(
            { err, userId: dbUser.id },
            'Failed to delete DB test user, skipping',
          )
        }
      }

      // 2. Delete Clerk users. Clerk's `query` filters server-side, so a
      // pass pages only through matching users, oldest-first, rather than
      // the whole instance; walking the whole instance outran the dev
      // deploys that kill a running pass. Matches are re-checked
      // client-side (`qa-` also hits e2e addresses) and `offset` advances
      // past the ones left behind, while deleted users drop out of the list.
      const clerkSearches = [
        {
          query: TEST_USER_DOMAIN,
          cutoffMs: e2eCutoff.getTime(),
          matches: (email: string) => email.endsWith(TEST_USER_DOMAIN),
        },
        {
          query: FIXTURE_USER_EMAIL_PREFIX,
          cutoffMs: fixtureCutoff.getTime(),
          matches: (email: string) => FIXTURE_USER_EMAIL_PATTERN.test(email),
        },
      ]
      let clerkDeleted = 0
      for (const { query, cutoffMs, matches } of clerkSearches) {
        let offset = 0
        for (;;) {
          signal?.throwIfAborted()
          const { data: page } = await clerkThrottle(() =>
            this.clerkClient.users.getUserList({
              query,
              limit: CLERK_PAGE_SIZE,
              offset,
              orderBy: '+created_at',
            }),
          )
          if (page.length === 0) break

          const stale = page.filter((user) => user.createdAt < cutoffMs)
          const toDelete = stale.filter((user) =>
            user.emailAddresses.some((e) => matches(e.emailAddress)),
          )

          let deletedThisPage = 0
          for (const clerkUser of toDelete) {
            signal?.throwIfAborted()
            try {
              await clerkThrottle(() =>
                this.clerkClient.users.deleteUser(clerkUser.id),
              )
              clerkDeleted++
              deletedThisPage++
              this.logger.info(
                { userId: clerkUser.id },
                'Deleted Clerk test user',
              )
            } catch (err) {
              this.logger.error(
                { err, userId: clerkUser.id },
                'Failed to delete Clerk test user, skipping',
              )
            }
          }

          // Oldest-first: once a page reaches users newer than the cutoff,
          // every later page is newer too.
          if (stale.length < page.length) break
          if (page.length < CLERK_PAGE_SIZE) break
          offset += page.length - deletedThisPage
        }
      }

      this.logger.info(
        { dbDeleted, clerkDeleted },
        'Test user cleanup pass complete',
      )
    } catch (err) {
      if (signal?.aborted) throw err
      this.logger.error({ err }, 'Failed to delete test users')
    }
  }
}
