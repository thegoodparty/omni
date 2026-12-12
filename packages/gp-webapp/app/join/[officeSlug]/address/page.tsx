import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import type {
  ResidentJoinLookupResponse,
  ResidentProfileLookupResponse,
} from '@goodparty_org/contracts'
import { serverRequest } from 'gpApi/server-request'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import pageMetaData from 'helpers/metadataHelper'
import { joinStartPath, residentPath } from '../../paths'
import ResidentAddressForm from './ResidentAddressForm'

const meta = pageMetaData({
  title: 'Where do you live? | GoodParty.org',
  description:
    'Tell your elected official which part of the district you live in.',
  slug: '/join',
})

// Unlisted, like the rest of the sign-up.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// The address step, on the office in the path. Three gates decide whether it
// renders: the visitor has a session, holds a `resident` row on this office,
// and that office is still open (the profile route re-checks all three, so a
// page reached by URL cannot write anything the routes would refuse).
//
// A resident who has already answered is forwarded to their shell: this is the
// one page in the flow that a revisit must not show again, because finishing
// it twice would only rewrite the same row.
export default async function ResidentAddressPage({
  params,
}: PageProps<'/join/[officeSlug]/address'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  const { userId } = await auth()
  if (!userId) redirect(joinStartPath(officeSlug))

  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)
  if (!lookup?.office) notFound()

  const membership = (await getCurrentUserOrganizations()).find(
    (org) => org.slug === officeSlug,
  )
  if (membership?.role !== 'resident') redirect(joinStartPath(officeSlug))

  const existing = await serverRequest(
    'GET /v1/resident-join/profile',
    { officeSlug },
    { ignoreResponseError: true },
  )
  const profile: ResidentProfileLookupResponse['profile'] = existing.ok
    ? existing.data.profile
    : null
  if (profile) redirect(residentPath(officeSlug))

  return (
    <ResidentAddressForm
      officeSlug={officeSlug}
      officeName={lookup.office.officeName ?? 'your elected official'}
    />
  )
}
