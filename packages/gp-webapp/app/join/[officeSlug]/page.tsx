import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import Link from 'next/link'
import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { Button, GoodPartyOrgLogo } from '@styleguide'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import pageMetaData from 'helpers/metadataHelper'
import { joinAddressPath, joinStartPath } from '../paths'

const meta = pageMetaData({
  title: 'Sign up to hear from your elected official | GoodParty.org',
  description: 'Sign up to hear from your elected official.',
  slug: '/join',
})

// Unlisted: residents reach this from a link, and it must never outrank the
// official's own pages in a search result.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// The landing page for one office. It describes the panel and does nothing
// else: visiting this URL never joins anybody, signed in or not. Every office
// that is not open to sign-up (unknown, not a Serve office, no approved panel,
// panel stopped, or the rollout flag off for the office's owner) is a 404
// before anything renders, which is what makes the slug a resident carries
// forward trustworthy: it came from this page's own validated path.
export default async function JoinLandingPage({
  params,
}: PageProps<'/join/[officeSlug]'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params

  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)
  const office = lookup?.office
  if (!office) notFound()

  const { userId } = await auth()
  // A viewer who already holds a seat with this office goes where their own
  // access lives rather than through a sign-up they do not need. A RESIDENT is
  // sent one step further, to the address step, not straight to their shell:
  // that page forwards anyone who already answered, so this is also the path
  // back for a resident who joined but never finished the step.
  if (userId) {
    const existing = (await getCurrentUserOrganizations()).find(
      (org) => org.slug === officeSlug,
    )
    if (existing?.role === 'resident') redirect(joinAddressPath(officeSlug))
  }

  const officeLabel = office.officeName ?? 'your elected official'
  const officialLabel = office.officialName ?? 'Your elected official'
  const description = `${officialLabel} represents ${officeLabel} and wants to hear from the whole district, not just the loudest voices. Join and they'll be in touch about once a month.`

  return (
    <div className="flex min-h-[calc(100vh-64px)] items-center justify-center bg-white px-6 py-12">
      <div className="flex w-full max-w-[416px] flex-col gap-6">
        <div className="flex flex-col items-center gap-6">
          <GoodPartyOrgLogo className="h-9 w-12" />
          <div className="flex w-full flex-col gap-3">
            <h1 className="text-center text-[32px] leading-[44px] font-bold text-base-foreground font-outfit">
              Share what matters to you
            </h1>
            <p className="text-center text-sm leading-5 text-muted-foreground">
              {description}
            </p>
          </div>
        </div>

        <div className="flex flex-col items-center gap-4">
          <Button asChild className="w-full" data-testid="join-start">
            <Link href={joinStartPath(officeSlug)}>Join</Link>
          </Button>
          <p className="text-center text-xs leading-4 text-muted-foreground">
            Joining takes a minute, and you can leave at any time.
          </p>
        </div>

        <p className="text-center text-sm text-muted-foreground">
          <Link href="/" className="underline">
            Learn about GoodParty.org
          </Link>
        </p>
      </div>
    </div>
  )
}
