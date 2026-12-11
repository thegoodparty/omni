import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { notFound } from 'next/navigation'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import pageMetaData from 'helpers/metadataHelper'
import JoinDonePage from './JoinDonePage'

const meta = pageMetaData({
  title: 'Signing you up | GoodParty.org',
  description: 'Sign up to hear from your elected official.',
  slug: '/join',
})

// Unlisted, like the sign-up page it follows.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// The POST that writes the membership happens here rather than on the sign-up
// page, so a brand-new account's first API call is the one that joins, made
// with the session Clerk just created.
export default async function JoinDoneRoute({
  params,
}: PageProps<'/join/[officeSlug]/done'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params

  // The office is re-validated before the client POSTs: a slug that has closed
  // since the sign-up page rendered must 404 rather than half-succeed.
  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)
  if (!lookup?.office) notFound()

  return <JoinDonePage officeSlug={officeSlug} />
}
