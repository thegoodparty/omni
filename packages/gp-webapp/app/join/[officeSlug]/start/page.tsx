import { notFound } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import Link from 'next/link'
import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { Button, GoodPartyOrgLogo } from '@styleguide'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import pageMetaData from 'helpers/metadataHelper'
import JoinForm from '../JoinForm'
import { joinDonePath, residentPath } from '../../paths'

const meta = pageMetaData({
  title: 'Sign up to hear from your elected official | GoodParty.org',
  description: 'Sign up to hear from your elected official.',
  slug: '/join',
})

// Unlisted, like the landing page one click behind it.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// Where the landing page's Join button goes, and the only page that renders
// the sign-up form. Reached by URL directly, it re-validates the office the
// same way the landing page does, so nothing here trusts a path segment it did
// not resolve itself.
export default async function JoinStartPage({
  params,
}: PageProps<'/join/[officeSlug]/start'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params

  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)
  const office = lookup?.office
  if (!office) notFound()

  const { userId } = await auth()
  const signedInMembership = userId
    ? (await getCurrentUserOrganizations()).find((o) => o.slug === officeSlug)
    : undefined

  const officeLabel = office.officeName ?? 'your elected official'
  const officialLabel = office.officialName ?? 'your elected official'
  const caption = `It takes a minute. You'll hear from ${officeLabel} when there's something to share.`

  return (
    <div className="flex min-h-[calc(100vh-64px)] items-center justify-center bg-white px-6 py-12">
      <div className="flex w-full max-w-[416px] flex-col gap-6">
        <div className="flex flex-col items-center gap-6">
          <GoodPartyOrgLogo className="h-9 w-12" />
          <div className="flex w-full flex-col gap-3">
            <h1 className="text-center text-[32px] leading-[44px] font-bold text-base-foreground font-outfit">
              Sign up to hear from {officialLabel}
            </h1>
            <p className="text-center text-sm leading-5 text-muted-foreground">
              {caption}
            </p>
          </div>
        </div>

        {signedInMembership?.role === 'resident' ? (
          <div className="flex flex-col items-center gap-4">
            <p className="text-center text-sm leading-5 text-base-foreground">
              You&rsquo;re already signed up with {officeLabel}.
            </p>
            <Button asChild className="w-full">
              <Link href={residentPath(officeSlug)}>Go to your account</Link>
            </Button>
          </div>
        ) : signedInMembership ? (
          // The viewer already holds a seat with this office as a team member
          // or its owner. Signing up would add nothing, so send them where
          // their own access lives.
          <div className="flex flex-col items-center gap-4">
            <p className="text-center text-sm leading-5 text-base-foreground">
              You already have access to this office&rsquo;s account.
            </p>
            <Button asChild className="w-full">
              <Link
                href={
                  signedInMembership.role === 'volunteer'
                    ? '/volunteer'
                    : '/dashboard'
                }
              >
                Go to your dashboard
              </Link>
            </Button>
          </div>
        ) : userId ? (
          // Already signed in: no second account and no second password. The
          // done page makes the one request that records the membership, the
          // same one a fresh sign-up lands on.
          <div className="flex flex-col items-center gap-4">
            <Button asChild className="w-full">
              <Link href={joinDonePath(officeSlug)}>Sign up</Link>
            </Button>
            <p className="text-center text-xs leading-4 text-muted-foreground">
              Signing up for {officeLabel}.
            </p>
          </div>
        ) : (
          <JoinForm officeSlug={officeSlug} officeName={officeLabel} />
        )}

        <p className="text-center text-sm text-muted-foreground">
          <Link href="/" className="underline">
            Learn about GoodParty.org
          </Link>
        </p>
      </div>
    </div>
  )
}
