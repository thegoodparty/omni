import { BadRequestException } from '@nestjs/common'
import { DomainStatus, User } from '../../generated/prisma'
import { GP_DOMAIN_CONTACT } from '@/vendors/vercel/vercel.const'
import {
  hasRenderableName,
  isBioPublishable,
  isGenuineIssue,
} from './genericContent.util'

// The domain states a website may be published under. Shared by the wizard's
// PUT /websites/mine and the compliance_setup agent's publish path so the two
// cannot disagree about when an attached domain is too early to publish on.
export const PUBLISHABLE_DOMAIN_STATUSES: DomainStatus[] = [
  DomainStatus.submitted,
  DomainStatus.registered,
  DomainStatus.active,
]

const isNonEmpty = (value: string | undefined | null) =>
  typeof value === 'string' && value.trim().length > 0

const REQUIRED_PUBLISH_FIELDS: Array<{
  path: string
  check: (content: PrismaJson.WebsiteContent) => boolean
}> = [
  { path: 'about.bio', check: (c) => isBioPublishable(c.about?.bio) },
  {
    // Every issue must be genuine (real title+description, not the default),
    // not just one — otherwise a mixed array publishes with a blank-description
    // issue visible on the live site. Requires at least one issue.
    path: 'about.issues',
    check: (c) =>
      Array.isArray(c.about?.issues) &&
      c.about.issues.length > 0 &&
      c.about.issues.every(isGenuineIssue),
  },
  { path: 'contact.email', check: (c) => isNonEmpty(c.contact?.email) },
]

export const applyContactFallbacks = (content: PrismaJson.WebsiteContent) => {
  content.contact ||= {}
  if (!isNonEmpty(content.contact.address)) {
    content.contact.address =
      `${GP_DOMAIN_CONTACT.addressLine1}, ${GP_DOMAIN_CONTACT.city}, ` +
      `${GP_DOMAIN_CONTACT.state} ${GP_DOMAIN_CONTACT.zipCode}`
  }
  if (!isNonEmpty(content.contact.phone)) {
    content.contact.phone = GP_DOMAIN_CONTACT.phoneNumber
  }
}

export const assertReadyToPublish = (
  content: PrismaJson.WebsiteContent,
  user: User,
) => {
  const missing = REQUIRED_PUBLISH_FIELDS.filter(
    ({ check }) => !check(content),
  ).map(({ path }) => path)
  if (missing.length > 0) {
    throw new BadRequestException(
      `Website content is missing required fields for publishing: ${missing.join(', ')}`,
    )
  }
  // The site's headline and page title are derived from the candidate's name at
  // render time, so a nameless user publishes an empty hero — and verify-live's
  // candidate-identity check then fails against a page carrying no name.
  // Checked against firstName/lastName specifically, NOT getUserFullName: that
  // helper falls back to the legacy `user.name`, which the public website
  // response does not carry and candidate-sites therefore cannot render. A
  // name-only user would pass this gate and still ship a blank headline.
  if (!hasRenderableName(user)) {
    throw new BadRequestException(
      'Cannot publish: the campaign owner has no first or last name set.',
    )
  }
}
