import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { ClerkClient } from '@clerk/backend'
import {
  RESIDENT_ADDRESS_OUTSIDE_AREA_ERROR_CODE,
  SERVE_CIVIC_PANEL_SIGN_UP_FLAG,
  type ResidentJoinOffice,
  type ResidentJoinLookupResponse,
  type ResidentJoinResponse,
  type ResidentJoinCreateRequest,
  type ResidentPanelsResponse,
  type ResidentPhoneSyncResponse,
  type ResidentProfileLookupResponse,
  type ResidentProfileUpsertResponse,
  type ResidentProfileWriteRequest,
  cityNameCase,
} from '@goodparty_org/contracts'
import {
  CivicPanelStatus,
  ContactStatusField,
  ContactStatusSource,
  ManagedCivicPanelStatus,
  Organization,
  OrganizationRole,
  User,
} from '../../generated/prisma'
import { ContactStatusService } from '@/contactInteraction/services/contactStatus.service'
import { ContactsService } from '@/contacts/services/contacts.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { ElectionsService } from '@/elections/services/elections.service'
import { EmailService } from '@/email/email.service'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { FeaturesService } from '@/features/services/features.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { getUserFullName } from '@/users/util/users.util'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'
import { clerkCall } from '@/vendors/clerk/util/clerkCall.util'
import { APP_ROOT } from '@/shared/util/appEnvironment.util'
import {
  residentWelcomeEmailFrom,
  residentWelcomeEmailHtml,
  residentWelcomeEmailSubject,
  residentWelcomeEmailText,
} from '../util/residentWelcomeEmail.util'

// The resident is waiting on the address step, and the match read that follows
// has its own budget, so the ZIP check gets less than the match does.
const ZIP_CHECK_BUDGET_MS = 10_000

type ResidentJoinableOffice = {
  organization: Organization
  panelId: string
  office: ResidentJoinOffice
}

// The address half of a resident's onboarding answers. Spelled out rather than
// returned whole so the row's id, user id and timestamps never cross. Consent
// is NOT here: it is per panel, and comes off the caller's panel membership.
const SEAT_SELECT = {
  consentVersion: true,
  consentAcceptedAt: true,
  welcomeEmailSentAt: true,
} as const

const RESIDENT_PROFILE_SELECT = {
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  zip: true,
  googlePlaceId: true,
} as const

// A resident signs themselves up for an elected official's civic panel. This
// service resolves which office is open to sign-up and writes the panel
// membership; the page and its copy live in gp-webapp.
//
// Everything here fails closed: an unknown slug, a Win org, an office with no
// approved panel, a stopped panel, a flag read that errors, or a flag that is
// off all read as "no such office", and the caller 404s. Nothing about a
// panel's members, goal or owner's account crosses to a logged-out visitor.
@Injectable()
export class ResidentJoinService extends createPrismaBase(
  MODELS.CivicPanelMembership,
) {
  constructor(
    private readonly features: FeaturesService,
    private readonly organizations: OrganizationsService,
    private readonly contactStatus: ContactStatusService,
    private readonly elections: ElectionsService,
    private readonly email: EmailService,
    private readonly jobs: JobsService,
    private readonly contacts: ContactsService,
    private readonly voterQuery: VoterQueryService,
    @Inject(CLERK_CLIENT_PROVIDER_TOKEN)
    private readonly clerkClient: ClerkClient,
  ) {
    super()
  }

  async lookup(officeSlug: string): Promise<ResidentJoinLookupResponse> {
    const resolved = await this.resolveJoinableOfficeCached(officeSlug)
    return { office: resolved?.office ?? null }
  }

  // The panels this caller holds a seat on. A resident holds no
  // OrganizationMembership row, so this list is what tells the webapp a
  // zero-org account is a resident (rather than a brand-new signup) and which
  // office's shell it belongs in.
  async panels(user: User): Promise<ResidentPanelsResponse> {
    const memberships = await this.model.findMany({
      where: { userId: user.id },
      include: {
        civicPanel: {
          include: { organization: { include: { owner: true } } },
        },
      },
      orderBy: { createdAt: 'asc' },
    })
    const panels = await Promise.all(
      memberships.map(async ({ civicPanel: { organization } }) => ({
        officeSlug: organization.slug,
        officeName: await this.resolveOfficeName(organization),
        officialName: getUserFullName(organization.owner) || null,
        officialAvatarUrl: organization.owner.avatar ?? null,
      })),
    )
    return { panels }
  }

  // Idempotent, and additive only: an owner or an existing org member of any
  // role gets their own role back and no panel seat is touched, so joining a
  // panel twice can never overwrite a manager or a volunteer. There is no path
  // here that writes an organization membership or a team role at all.
  async join(
    { officeSlug, consentVersion, source }: ResidentJoinCreateRequest,
    user: User,
  ): Promise<ResidentJoinResponse> {
    // Deliberately the uncached read: this one authorises a real membership
    // row, so it must see a panel the moment it closes rather than up to a
    // minute later.
    const resolved = await this.resolveJoinableOffice(officeSlug)
    // A 404, never a 403: an office that is not open to sign-up must not say
    // whether it exists.
    if (!resolved) throw new NotFoundException('Office not found')
    const { organization, panelId, office } = resolved

    if (organization.ownerId === user.id) {
      return { office, role: OrganizationRole.owner, alreadyMember: true }
    }

    const existingOrgMembership =
      await this.client.organizationMembership.findUnique({
        where: {
          organizationSlug_userId: {
            organizationSlug: organization.slug,
            userId: user.id,
          },
        },
        select: { role: true },
      })
    // A legacy `resident` row from the release before CivicPanelMembership
    // existed (written by an old task during the roll-out drain) is not an
    // org membership: fall through and heal it into a panel seat. Any other
    // org role is a real team seat and comes back untouched.
    if (
      existingOrgMembership &&
      existingOrgMembership.role !== OrganizationRole.resident
    ) {
      return {
        office,
        role: existingOrgMembership.role,
        alreadyMember: true,
      }
    }

    // The consent ticked on the join form, stamped here rather than taken from
    // the caller, like the address step's. A seat that already holds consent
    // keeps it: joining again agrees to nothing new.
    const consent = consentVersion
      ? { consentVersion, consentAcceptedAt: new Date() }
      : null

    const existingSeat = await this.model.findUnique({
      where: {
        civicPanelId_userId: { civicPanelId: panelId, userId: user.id },
      },
      select: { userId: true, consentAcceptedAt: true },
    })
    if (existingSeat) {
      if (consent && !existingSeat.consentAcceptedAt) {
        await this.model.updateMany({
          where: {
            civicPanelId: panelId,
            userId: user.id,
            consentAcceptedAt: null,
          },
          data: consent,
        })
      }
      return { office, role: OrganizationRole.resident, alreadyMember: true }
    }

    try {
      await this.model.create({
        data: {
          civicPanelId: panelId,
          userId: user.id,
          joinSource: source ?? null,
          ...consent,
        },
      })
      return { office, role: OrganizationRole.resident, alreadyMember: false }
    } catch (err) {
      // Two submits (a double-click, two tabs) race the read above.
      // @@id([civicPanelId, userId]) keeps one row; read back the winner
      // rather than erroring, so the response is always the persisted row and
      // never the request.
      // The winner may be a join that carried no consent, so fill an empty
      // stamp here too.
      if (!isUniqueConstraintError(err)) throw err
      await this.model.findUniqueOrThrow({
        where: {
          civicPanelId_userId: { civicPanelId: panelId, userId: user.id },
        },
        select: { userId: true },
      })
      if (consent) {
        await this.model.updateMany({
          where: {
            civicPanelId: panelId,
            userId: user.id,
            consentAcceptedAt: null,
          },
          data: consent,
        })
      }
      return { office, role: OrganizationRole.resident, alreadyMember: true }
    }
  }

  // The resident's own onboarding answers, read for one office. Guarded the
  // same way the panel seat is: a CivicPanelMembership on a real, still-open
  // Serve office, or nothing. Uses the cached office resolution because a read
  // authorises no new row, so a repeat visit of this page costs no flag call.
  //
  // Two facts with two owners: the address, which is one per person, and the
  // consent, which is an agreement with THIS panel and lives on this panel's
  // membership. A resident who joined a second office reads back the address
  // they already gave with null consent, which is how the page knows to ask
  // them again for the office and not for the address.
  async profile(
    officeSlug: string,
    user: User,
  ): Promise<ResidentProfileLookupResponse> {
    const { panelId } = await this.assertResident(officeSlug, user, {
      cached: true,
    })
    const [profile, seat, phoneRow] = await Promise.all([
      this.client.residentProfile.findUnique({
        where: { userId: user.id },
        select: RESIDENT_PROFILE_SELECT,
      }),
      this.model.findUnique({
        where: {
          civicPanelId_userId: { civicPanelId: panelId, userId: user.id },
        },
        select: { consentVersion: true, consentAcceptedAt: true },
      }),
      this.client.user.findUnique({
        where: { id: user.id },
        select: { phone: true, phoneVerifiedAt: true },
      }),
    ])
    // Only a verified number crosses: a number typed into a form has no
    // stamp and reads as null, so a later step can treat this as evidence.
    const phone =
      phoneRow?.phoneVerifiedAt && phoneRow.phone
        ? { number: phoneRow.phone, verifiedAt: phoneRow.phoneVerifiedAt }
        : null
    const consentAcceptedAt = seat?.consentAcceptedAt ?? null
    if (!profile) return { profile: null, phone, consentAcceptedAt }
    return {
      profile: {
        ...profile,
        consentVersion: seat?.consentVersion ?? null,
        consentAcceptedAt,
      },
      phone,
      consentAcceptedAt,
    }
  }

  // Whether anyone in the office's district lives in this ZIP. `null` is
  // "cannot tell" (no district yet, a failed or slow read), and the address
  // saves: a system error never holds a resident out.
  private async zipInDistrict(
    organization: Organization,
    zip: string,
  ): Promise<boolean | null> {
    const abort = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const outOfTime = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ZIP_CHECK_BUDGET_MS)
    })
    const read = this.contacts
      .resolveEligibleDistrict(organization)
      .then(({ districtId, dataset }) =>
        this.voterQuery.hasZipInDistrict(districtId, dataset, zip.slice(0, 5), {
          signal: abort.signal,
        }),
      )
      .catch((err: Error) => {
        if (!abort.signal.aborted) {
          this.logger.warn(
            { err, organizationSlug: organization.slug },
            'resident ZIP check failed; the address saves unchecked',
          )
        }
        return null
      })
    const result = await Promise.race([read, outOfTime])
    clearTimeout(timer)
    if (result === null && !abort.signal.aborted) {
      abort.abort()
    }
    return result
  }

  // Upsert, so the address step can be revisited without a second row, and
  // every write re-checks the gate: an office that closed since the resident
  // joined stops accepting new answers. The address is written once per
  // resident, because it is a fact about the person. The consent is stamped on
  // THIS panel's membership, because it is an agreement with this panel: the
  // timestamp comes from here, never from the caller, and re-saving the address
  // for one office never touches another panel's consent.
  async saveProfile(
    input: ResidentProfileWriteRequest,
    user: User,
  ): Promise<ResidentProfileUpsertResponse> {
    // The uncached resolution, for the same reason joining uses it: this
    // writes a real row and must see a panel the moment it closes.
    const { panelId, organization } = await this.assertResident(
      input.officeSlug,
      user,
      { cached: false },
    )
    const seatKey = {
      civicPanelId_userId: { civicPanelId: panelId, userId: user.id },
    }
    // No version in the body means the join form already took this office's
    // consent. A seat without one has agreed to nothing, so its address is not
    // saved: the step must ask. Checked before the warehouse read, so a
    // request that saves nothing never pays for one.
    if (!input.consentVersion) {
      const existing = await this.model.findUnique({
        where: seatKey,
        select: { consentAcceptedAt: true },
      })
      if (!existing?.consentAcceptedAt) {
        throw new BadRequestException('Consent is required')
      }
    }
    const officeState = await this.officeState(organization)
    // Compared only when it is a 2-letter code like the address's, so a
    // differently spelled state is "cannot tell", never a false block.
    if (
      officeState &&
      /^[A-Z]{2}$/.test(officeState) &&
      officeState !== input.state
    ) {
      throw new BadRequestException({
        message: 'This address is outside the office',
        errorCode: RESIDENT_ADDRESS_OUTSIDE_AREA_ERROR_CODE,
      })
    }
    if ((await this.zipInDistrict(organization, input.zip)) === false) {
      throw new BadRequestException({
        message: 'This address is outside the office',
        errorCode: RESIDENT_ADDRESS_OUTSIDE_AREA_ERROR_CODE,
      })
    }

    const address = {
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      state: input.state,
      zip: input.zip,
      googlePlaceId: input.googlePlaceId,
    }
    const [profile, seat] = await this.client.$transaction([
      this.client.residentProfile.upsert({
        where: { userId: user.id },
        create: { userId: user.id, ...address },
        update: address,
        select: RESIDENT_PROFILE_SELECT,
      }),
      input.consentVersion
        ? this.model.update({
            where: seatKey,
            data: {
              consentVersion: input.consentVersion,
              consentAcceptedAt: new Date(),
            },
            select: SEAT_SELECT,
          })
        : this.model.findUniqueOrThrow({
            where: seatKey,
            select: SEAT_SELECT,
          }),
    ])
    // The address is the last step a resident must answer, so a seat with
    // consent, a verified phone and an address has finished setup. The key
    // keeps a re-save from queueing a second email while one is queued, and
    // the worker's stamp keeps it from sending twice after that.
    if (
      seat.consentAcceptedAt &&
      user.phoneVerifiedAt &&
      !seat.welcomeEmailSentAt
    ) {
      try {
        await this.jobs.send(
          'residentWelcomeEmail',
          { civicPanelId: panelId, userId: user.id },
          { key: `${panelId}:${user.id}` },
        )
      } catch (err) {
        // The address and consent are already saved, so the queue failing
        // must not fail the request; a re-save queues the email again.
        this.logger.error(
          { err, civicPanelId: panelId, userId: user.id },
          'failed to send residentWelcomeEmail',
        )
      }
    }
    return {
      profile: {
        ...profile,
        consentVersion: seat.consentVersion,
        consentAcceptedAt: seat.consentAcceptedAt,
      },
    }
  }

  // The thank-you email, from the `residentWelcomeEmail` job. Sent once per
  // seat: a seat already stamped sends nothing. The stamp lands after the send,
  // so an attempt that dies between the two sends one more copy on retry,
  // which is better than a resident who never hears back. A seat that is gone,
  // or an office no longer open to sign-up, sends nothing.
  async sendWelcomeEmail({
    data: { civicPanelId, userId },
  }: JobRun<{ civicPanelId: string; userId: number }>): Promise<void> {
    const seat = await this.model.findUnique({
      where: { civicPanelId_userId: { civicPanelId, userId } },
      include: {
        user: true,
        civicPanel: {
          include: { organization: { include: { owner: true } } },
        },
      },
    })
    if (!seat || seat.welcomeEmailSentAt) return
    const { user } = seat
    const { organization } = seat.civicPanel
    const resolved = await this.resolveJoinableOffice(organization.slug)
    if (!resolved) return
    const officialName = getUserFullName(organization.owner)
    if (!officialName || !user.email) return
    const input = {
      residentFirstName: user.firstName || null,
      officialName,
      officialFirstName: organization.owner.firstName || officialName,
      officeName: resolved.office.officeName,
      officialAvatarUrl: organization.owner.avatar ?? null,
      shareUrl: `${APP_ROOT}/join/${organization.slug}?src=share`,
    }
    await this.email.sendEmail({
      to: user.email,
      from: residentWelcomeEmailFrom(officialName),
      subject: residentWelcomeEmailSubject(input.residentFirstName),
      message: residentWelcomeEmailText(input),
      html: residentWelcomeEmailHtml(input),
    })
    await this.model.update({
      where: { civicPanelId_userId: { civicPanelId, userId } },
      data: { welcomeEmailSentAt: new Date() },
    })
  }

  // Copies a phone the resident verified in Clerk onto their account. Clerk
  // holds the proof: the number is typed on the already-signed-in resident's
  // own Clerk profile and verified there by SMS, and the request carries no
  // phone at all — a typed number is not evidence. Only Clerk's PRIMARY phone
  // and only when Clerk says it is verified: a number merely sitting on the
  // account proves nothing.
  //
  // Idempotent: a resident who already verified this number gets the same
  // answer back, and the stamp is refreshed rather than refused.
  async syncPhone(
    officeSlug: string,
    user: User,
  ): Promise<ResidentPhoneSyncResponse> {
    // The uncached gate, like the profile write: this authorises a real column
    // write and must see a panel the moment it closes.
    await this.assertResident(officeSlug, user, { cached: false })
    if (!user.clerkId) {
      throw new BadGatewayException('Could not read your phone number')
    }
    const { clerkId } = user
    const clerkUser = await clerkCall(
      'users.getUser',
      { 'clerk.user_id': clerkId },
      () => this.clerkClient.users.getUser(clerkId),
    ).catch((err: Error) => {
      this.logger.error(
        { err, userId: user.id },
        'Failed to read Clerk user for phone sync',
      )
      throw new BadGatewayException('Could not read your phone number')
    })
    // Clerk's own E.164 number, and Clerk has verified it: taken as-is, the way
    // ClerkAuthService.nativePhoneOf does. An unverified primary is normal on
    // the dev Clerk instance and must not count.
    const primary = clerkUser.primaryPhoneNumber
    if (!primary?.phoneNumber || primary.verification?.status !== 'verified') {
      throw new BadRequestException('Verify your phone number first')
    }
    const number = primary.phoneNumber
    const verifiedAt = new Date()
    await this.client.user.update({
      where: { id: user.id },
      data: { phone: number, phoneVerifiedAt: verifiedAt },
    })
    return { phone: { number, verifiedAt } }
  }

  // The write line for a resident profile: the caller must hold a
  // CivicPanelMembership on an office that still resolves as open. The owner
  // and every team role are NOT residents of their own office and are refused,
  // as is anyone with no seat at all. A 404, never a 403, matching the join
  // routes: an office that is not open must not say whether it exists.
  //
  // Public so a later match route gates on exactly the same predicate rather
  // than restating it; it returns the resolved office because that step needs
  // the org to resolve a district.
  // The state the office serves, from the district the org's contacts read
  // (an override first, as `resolveDistrictInfoFromOrg` does) or else its
  // position. Only the state: it is the one boundary a typed address and the
  // district agree on spelling, so a mismatch is certain. A city or county
  // office's own line needs a geocode we do not run (ADR
  // `2026-12-25-resident-address-outside-the-office`).
  //
  // Null when it cannot be told, and the resident continues: a failed
  // election read must not hold anyone on the address step. The warn is the
  // record of the skipped check; the same stale-row case is already alerted
  // on by the organization reads.
  private async officeState(
    organization: Organization,
  ): Promise<string | null> {
    try {
      if (organization.overrideDistrictId) {
        const district = await this.elections.getDistrict(
          organization.overrideDistrictId,
        )
        return district?.state.toUpperCase() ?? null
      }
      if (!organization.positionId) return null
      const position = await this.elections.getPositionById(
        organization.positionId,
      )
      return position?.state.toUpperCase() ?? null
    } catch (err) {
      this.logger.warn({
        err,
        organizationSlug: organization.slug,
        msg: 'Resident address area check skipped; office state did not resolve',
      })
      return null
    }
  }

  async assertResident(
    officeSlug: string,
    user: User,
    options: { cached: boolean } = { cached: false },
  ): Promise<ResidentJoinableOffice> {
    const resolved = options.cached
      ? await this.resolveJoinableOfficeCached(officeSlug)
      : await this.resolveJoinableOffice(officeSlug)
    if (!resolved) throw new NotFoundException('Office not found')

    const seat = await this.model.findUnique({
      where: {
        civicPanelId_userId: {
          civicPanelId: resolved.panelId,
          userId: user.id,
        },
      },
      select: { userId: true },
    })
    if (!seat) throw new NotFoundException('Office not found')
    return resolved
  }

  // The match route's gate: a panel seat AND this office's own consent. The
  // seat alone is not enough, because consent is an agreement with one office
  // and a resident who agreed to another one holds a seat here too. The match
  // writes the single global `residentPersonId`, so running it before this
  // office has asked would record an answer to a question it never put. A 400,
  // matching the other out-of-order answers on this module.
  async assertConsented(
    officeSlug: string,
    user: User,
  ): Promise<ResidentJoinableOffice> {
    const resolved = await this.assertResident(officeSlug, user)
    const seat = await this.model.findUnique({
      where: {
        civicPanelId_userId: {
          civicPanelId: resolved.panelId,
          userId: user.id,
        },
      },
      select: { consentAcceptedAt: true },
    })
    if (!seat?.consentAcceptedAt) {
      throw new BadRequestException(
        'Agree to share your address with this office first',
      )
    }
    return resolved
  }

  // Seed the resident's panel membership in the layered contact status the
  // official's CRM shows ("On your civic panel", the civicPanelMember filter)
  // and the panel readers count. The sign-up writes a CivicPanelMembership
  // seat and consent; nothing on that path writes this table, so a freshly
  // signed-up resident read as `left` there.
  //
  // Called on the server from the match, the moment `residentPersonId` is
  // written — the status is keyed by person id, so that is the first moment it
  // can be written, and doing it in the same request is what keeps a resident
  // from being left off the panel by a dropped follow-up call.
  //
  // Seeds ONCE and never overwrites: a resident who has since left the panel
  // (a STOP/LEAVE reply, a canvass answer, the official removing them) is a
  // `left` row by then, and re-writing `member` would put someone who opted
  // out back on the panel and into its sends.
  async seedPanelMember(
    organizationSlug: string,
    personId: string,
  ): Promise<void> {
    const current = await this.contactStatus.currentStatusForPeople(
      organizationSlug,
      ContactStatusField.civic_panel,
      [personId],
    )
    if (current.has(personId)) return
    await this.contactStatus.changeStatus({
      organizationSlug,
      personId,
      field: ContactStatusField.civic_panel,
      toValue: CivicPanelStatus.member,
      source: ContactStatusSource.resident_signup,
      // The resident did this themselves; no official acted.
      actorUserId: null,
      fallbackFromValue: CivicPanelStatus.left,
    })
  }

  private async resolveOfficeName(
    organization: Organization,
  ): Promise<string | null> {
    try {
      const { positionName } =
        await this.organizations.resolvePositionContextByOrgSlug(
          organization.slug,
        )
      return positionName
    } catch (err) {
      // A dangling positionId is a repair job on a private office; listing a
      // resident's own panels must not fail over it.
      this.logger.warn({
        err,
        officeSlug: organization.slug,
        msg: 'Resident panel office position did not resolve',
      })
      return null
    }
  }

  // The one predicate both routes share: a real Serve office (an `eo-` org
  // with an elected office on it), whose managed civic panel the official
  // approved and has not stopped, and whose owner's `serve-civic-panel-sign-up`
  // reads on. `paused` closes nothing here: pause holds the office's text
  // invites, and a resident can still join the panel. The flag is read for the
  // office's OWNER, never the visitor — the rollout follows the office, and a
  // logged-out visitor has no identity to bucket.
  // Keyed by slug, holding the resolved row (or null) and when it was read.
  // Not a Nest cache provider: the entry is per slug, not per request identity,
  // and the only invalidation that matters is the passage of time.
  private readonly joinableCache = new Map<
    string,
    { value: ResidentJoinableOffice | null; at: number }
  >()

  private static readonly JOINABLE_TTL_MS = 60_000
  private static readonly JOINABLE_CACHE_MAX = 1_000

  // Cheap in front of the reads below, which include a metered Amplitude call.
  //
  // The answer is the same for every visitor of a slug, so a repeat view of a
  // shared link costs nothing after the first. The trade is that turning a
  // panel's rollout flag (or stopping its panel) takes up to a minute to show,
  // which is well inside how fast a rollout propagates anyway. The miss path is
  // fatal-safe: `resolveJoinableOffice` throws on a real failure, and a thrown
  // read is never cached.
  private async resolveJoinableOfficeCached(
    officeSlug: string,
  ): Promise<ResidentJoinableOffice | null> {
    const cached = this.joinableCache.get(officeSlug)
    if (
      cached &&
      Date.now() - cached.at < ResidentJoinService.JOINABLE_TTL_MS
    ) {
      return cached.value
    }

    const value = await this.resolveJoinableOffice(officeSlug)
    if (this.joinableCache.size >= ResidentJoinService.JOINABLE_CACHE_MAX) {
      const oldest = this.joinableCache.keys().next()
      if (!oldest.done) this.joinableCache.delete(oldest.value)
    }
    this.joinableCache.set(officeSlug, { value, at: Date.now() })
    return value
  }

  private async resolveJoinableOffice(
    officeSlug: string,
  ): Promise<ResidentJoinableOffice | null> {
    const organization = await this.client.organization.findUnique({
      where: { slug: officeSlug },
      include: { owner: true },
    })
    if (!organization || !organization.slug.startsWith('eo-')) return null

    const [electedOffice, panel] = await Promise.all([
      this.client.electedOffice.findUnique({
        where: { organizationSlug: organization.slug },
        select: { id: true },
      }),
      this.client.managedCivicPanel.findUnique({
        where: { organizationSlug: organization.slug },
        select: { id: true, status: true },
      }),
    ])
    if (!electedOffice || !panel) return null
    if (panel.status === ManagedCivicPanelStatus.stopped) return null

    const enabled = await this.features.isFeatureEnabled({
      user: organization.ownerId,
      feature: SERVE_CIVIC_PANEL_SIGN_UP_FLAG,
    })
    if (!enabled) return null

    let officeName: string | null
    try {
      const { positionName } =
        await this.organizations.resolvePositionContextByOrgSlug(
          organization.slug,
        )
      officeName = positionName
    } catch (err) {
      // A dangling positionId is a repair job on a private office, and a
      // public page must not be the thing that reports it. Read as closed.
      this.logger.warn({
        err,
        officeSlug: organization.slug,
        msg: 'Resident sign-up office position did not resolve; treating it as closed',
      })
      return null
    }

    return {
      organization,
      panelId: panel.id,
      office: {
        officeSlug: organization.slug,
        officeName,
        officialName: getUserFullName(organization.owner) || null,
        officialAvatarUrl: organization.owner.avatar ?? null,
        place: await this.resolvePlace(organization),
      },
    }
  }

  // The town the office serves, for copy like "make Maplewood better". It
  // only flavours the copy, so a failed district read is no town rather than
  // a closed office or a held email.
  private async resolvePlace(
    organization: Organization,
  ): Promise<string | null> {
    try {
      const district = await this.organizations.getDistrictForOrgSlug(
        organization.slug,
      )
      const city = district?.l2Name
        ? OrganizationsService.extractCityFromDistrictName(district.l2Name)
        : null
      return city ? cityNameCase(city) : null
    } catch (err) {
      this.logger.warn({
        err,
        organizationSlug: organization.slug,
        msg: 'Resident sign-up place did not resolve; copy goes without it',
      })
      return null
    }
  }
}
