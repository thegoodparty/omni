import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import { getCurrentUserResidentPanels } from 'helpers/getCurrentUserResidentPanels'
import pageMetaData from 'helpers/metadataHelper'
import JoinPanel from './JoinPanel'
import { residentSetupPath } from '../paths'

const meta = pageMetaData({
  title: 'Sign up to hear from your elected official | GoodParty.org',
  description: 'Sign up to hear from your elected official.',
  slug: '/join',
})

// Unlisted: residents reach this from a link, and it must never outrank the
// official's own pages in a search result.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// The one public resident page, and the only path under `/join` that exists.
// Opening the link never joins anybody, signed in or not, which is what makes
// the link safe to share. A signed-out visitor sees the sign-up form at once; a
// signed-in one presses Join. The POST that records the membership runs from
// this page once Clerk has a session.
//
// Every office that is not open to sign-up (unknown, not a Serve office, no
// approved panel, panel stopped, or the rollout flag off for the office's
// owner) is a 404 before anything renders, which is what makes the slug a
// resident carries forward trustworthy: it came from this page's own validated
// path.
export default async function JoinLandingPage({
  params,
  searchParams,
}: PageProps<'/join/[officeSlug]'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  // A link another resident shared from their thank-you screen. Recorded on
  // the seat; it changes nothing about what this page shows or does.
  const { src } = await searchParams
  const source = src === 'share' ? 'share' : undefined

  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)
  const office = lookup?.office
  if (!office) notFound()

  const { userId } = await auth()
  // A viewer who already holds a seat with this office goes where their own
  // access lives rather than through a sign-up they do not need. An
  // organization seat on this office outranks a panel seat: someone who joined
  // the panel and later accepted a team invite goes to the dashboard or
  // volunteer home they already have. A resident is sent to their onboarding,
  // not straight to their shell: the setup page is the one place that asks
  // whether they still owe a step, and forwards anyone who already answered on
  // to the shell. That also makes this the way back for a resident who joined
  // and never finished. An org on a different office is not a seat here, so the
  // panel seat on this office still routes them.
  if (userId) {
    const [organizations, panels] = await Promise.all([
      getCurrentUserOrganizations(),
      getCurrentUserResidentPanels(),
    ])
    const existing = organizations.find((org) => org.slug === officeSlug)
    if (existing?.role === 'volunteer') redirect('/volunteer')
    if (existing) redirect('/dashboard')
    if (panels.some((panel) => panel.officeSlug === officeSlug)) {
      redirect(residentSetupPath(officeSlug))
    }
  }

  return (
    <JoinPanel
      officeSlug={officeSlug}
      source={source}
      office={{
        officialName: office.officialName,
        officeName: office.officeName,
        officialAvatarUrl: office.officialAvatarUrl,
        place: office.place,
      }}
    />
  )
}
