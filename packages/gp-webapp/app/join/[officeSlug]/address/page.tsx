import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import { Alert } from '@styleguide'
import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { serverRequest } from 'gpApi/server-request'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import pageMetaData from 'helpers/metadataHelper'
import { joinMatchPath, joinStartPath } from '../../paths'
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
// A resident who has already answered is forwarded to the match step: this is
// the one page in the flow that a revisit must not show again, because
// finishing it twice would only rewrite the same row. The match step forwards
// anyone who has also answered that on to their shell.
//
// A profile read that FAILS is not the same as one that returns nothing. The
// write is an upsert, so rendering the empty form at somebody who already
// answered would silently replace their address and re-stamp their consent.
// A failed read therefore shows an error and no form, which is the one exit
// that cannot overwrite anything.',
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
  const office = lookup?.office
  if (!office) notFound()

  const membership = (await getCurrentUserOrganizations()).find(
    (org) => org.slug === officeSlug,
  )
  if (membership?.role !== 'resident') redirect(joinStartPath(officeSlug))

  const existing = await serverRequest(
    'GET /v1/resident-join/profile',
    { officeSlug },
    { ignoreResponseError: true },
  )
  if (!existing.ok) {
    return (
      <div className="flex min-h-[calc(100vh-64px)] items-center justify-center bg-white px-6 py-12">
        <div className="flex w-full max-w-[480px] flex-col gap-4">
          <h1 className="text-[32px] leading-[44px] font-bold text-base-foreground font-outfit">
            Where do you live?
          </h1>
          <Alert variant="destructive">
            We couldn&rsquo;t load what you saved. Refresh the page to try
            again.
          </Alert>
        </div>
      </div>
    )
  }
  if (existing.data.profile) redirect(joinMatchPath(officeSlug))

  return (
    <ResidentAddressForm
      officeSlug={officeSlug}
      officeName={office.officeName ?? 'your elected official'}
    />
  )
}
