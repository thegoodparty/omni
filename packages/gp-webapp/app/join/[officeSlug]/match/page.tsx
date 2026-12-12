import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { serverRequest } from 'gpApi/server-request'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import pageMetaData from 'helpers/metadataHelper'
import { joinAddressPath, joinStartPath } from '../../paths'
import ResidentMatchStep from './ResidentMatchStep'

const meta = pageMetaData({
  title: 'Is this you? | GoodParty.org',
  description: 'Confirm the person we found so your official reaches you.',
  slug: '/join',
})

// Unlisted, like the rest of the sign-up.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// The match step, on the office in the path. The same three gates as the
// address page — a session, a `resident` row on this office, and an office
// still open — and one more of its own: the address has to be answered first,
// because it is what the match reads.
//
// A resident who already answered goes on to their shell here rather than
// seeing a question with no way to change its answer. The step itself decides
// that from the match response, so this page does not read the profile: the
// match is the only thing that writes `residentPersonId`, and asking it is
// what tells us whether there is a question left.
export default async function ResidentMatchPage({
  params,
}: PageProps<'/join/[officeSlug]/match'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  const { userId } = await auth()
  if (!userId) redirect(joinStartPath(officeSlug))

  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)
  const office = lookup?.office
  if (!office) notFound()

  const membership = (await getCurrentUserOrganizations()).find(
    (org) => org.slug === officeSlug,
  )
  if (membership?.role !== 'resident') redirect(joinStartPath(officeSlug))

  // A failed profile read is not a missing one: without knowing whether the
  // address was answered, this page cannot tell a resident mid-flow from one
  // arriving by URL. Sending them to the address step is safe either way,
  // because that page forwards anyone who already answered on to here.
  const existing = await serverRequest(
    'GET /v1/resident-join/profile',
    { officeSlug },
    { ignoreResponseError: true },
  )
  if (!existing.ok || !existing.data.profile)
    redirect(joinAddressPath(officeSlug))

  return (
    <ResidentMatchStep
      officeSlug={officeSlug}
      officeName={office.officeName ?? 'your elected official'}
    />
  )
}
