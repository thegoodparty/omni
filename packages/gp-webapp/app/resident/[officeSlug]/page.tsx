import { redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import type { JoinOfficeLookupResponse } from '@goodparty_org/contracts'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import pageMetaData from 'helpers/metadataHelper'
import ResidentShell from './ResidentShell'

const meta = pageMetaData({
  title: 'Your account | GoodParty.org',
  description: 'Hear from your elected official.',
  slug: '/resident',
})

// Unlisted and per-office, like the sign-up page that leads here.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// A resident's minimal shell. It shows the office they signed up with and who
// holds it. No dashboard nav, no campaign data: a resident holds none of those.
// The membership that grants this page is the caller's own `resident` row, read
// from the org list's per-viewer role — the same source every org-scoped
// surface trusts.
//
// The switcher is the way back. A person can be a resident of one office and a
// candidate, an official or a volunteer somewhere else, so the shell renders
// `ResidentOrgSwitcher`, which reads the org list from the root provider
// (`PageWrapper` mounts it for every authed page) and renders nothing when
// there is only one org to pick from — a resident-only account gets no control
// at all. Deliberately not seeded with this page's own slug: visiting a panel
// must not make it the ambient org, so the selection stays whatever the cookie
// resolves to, which for a multi-org account is the user's own org.
export default async function ResidentPage({
  params,
}: PageProps<'/resident/[officeSlug]'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  const { userId } = await auth()
  if (!userId) redirect(`/join/${encodeURIComponent(officeSlug)}`)

  const organizations = await getCurrentUserOrganizations()
  const membership = organizations.find((org) => org.slug === officeSlug)
  // Not signed up with this office (a resident of another panel, or a team
  // member whose role is not resident) goes back to the office's own sign-up
  // page rather than seeing a shell they have no membership behind.
  if (membership?.role !== 'resident') {
    redirect(`/join/${encodeURIComponent(officeSlug)}`)
  }

  const lookup = await unAuthFetch<JoinOfficeLookupResponse>(
    '/join',
    { officeSlug },
    0,
  ).catch(() => null)

  // The panel closed for new sign-ups after this person joined (the panel was
  // stopped, or the office's rollout flag went dark). Their membership is still
  // real, so the shell renders with what it already knows rather than 404ing
  // the one page this account has.
  return (
    <ResidentShell
      officeName={lookup?.office?.officeName ?? null}
      officialName={lookup?.office?.officialName ?? null}
      organizations={organizations}
      activeSlug={membership.slug}
    />
  )
}
