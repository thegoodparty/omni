import { Injectable } from '@nestjs/common'
import {
  isEmailProfileUrl,
  type EmailContentDraft,
} from '@goodparty_org/contracts'
import { format } from 'date-fns'
import { PublicProfileAddressService } from '@/personProfiles/services/public-profile-address.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { SENDER_PROFILE_TIMEOUT_MS } from '../senderProfileTimeout.const'

// The signature's "My public profile" link is the organization owner's
// public profile page, never what a client sent: gp-api fills it at save,
// preview, test send and prepare. Win and Serve resolve the same way, since
// both organizations are owned by the person whose page it is.
@Injectable()
export class OutreachEmailProfileService extends createPrismaBase(
  MODELS.Organization,
) {
  constructor(private readonly addresses: PublicProfileAddressService) {
    super()
  }

  // Empty when the content has no signature (no lookup at all), when the
  // owner has no live page, or when the page's address is not one an email
  // may link to (a local WEBAPP_ROOT_URL is plain http on localhost).
  // `requireResolved` is for prepare: the SES template is built once for
  // every recipient, so an election-api outage must fail the job (which
  // retries) instead of sending the whole email without the link. A person
  // election-api answers for with no slug is permanent, so that email goes
  // out without the link, like a page that is not live.
  async withProfileUrl(
    organizationSlug: string,
    content: EmailContentDraft,
    { requireResolved = false }: { requireResolved?: boolean } = {},
  ): Promise<EmailContentDraft> {
    if (!content.blocks.some((block) => block.type === 'signature')) {
      return content
    }
    const profileUrl = await this.profileUrlFor(
      organizationSlug,
      requireResolved,
    )
    return {
      ...content,
      blocks: content.blocks.map((block) =>
        block.type === 'signature' ? { ...block, profileUrl } : block,
      ),
    }
  }

  // For reads that show the link before anything is saved, like the sender
  // view: same rules as the signature, null instead of empty, never throws
  // on an election-api outage, and null once SENDER_PROFILE_TIMEOUT_MS
  // passes. Prisma cannot cancel the election-db read, so a timed-out lookup
  // runs on in the background; when it lands it still fills the address
  // cache, so the next open gets the link.
  async profileUrl(organizationSlug: string): Promise<string | null> {
    let timer: NodeJS.Timeout | undefined
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        this.logger.warn(
          { organizationSlug, timeoutMs: SENDER_PROFILE_TIMEOUT_MS },
          'Sender profile link lookup timed out',
        )
        resolve(null)
      }, SENDER_PROFILE_TIMEOUT_MS)
    })
    const lookup = this.profileUrlFor(organizationSlug, false).then(
      (url) => url || null,
    )
    try {
      return await Promise.race([lookup, timedOut])
    } finally {
      clearTimeout(timer)
    }
  }

  private async profileUrlFor(
    organizationSlug: string,
    requireResolved: boolean,
  ): Promise<string> {
    const organization = await this.model.findUnique({
      where: { slug: organizationSlug },
      select: {
        owner: {
          select: {
            personProfile: {
              select: { personId: true, publishedAt: true, deletedAt: true },
            },
          },
        },
      },
    })
    const address = await this.addresses.resolve(
      organization?.owner.personProfile ?? null,
      format(new Date(), 'yyyy-MM-dd'),
      { throwOnFailure: requireResolved },
    )
    return address.status === 'live' && isEmailProfileUrl(address.url)
      ? address.url
      : ''
  }
}
