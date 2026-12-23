import { redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import { getCurrentUserResidentPanels } from 'helpers/getCurrentUserResidentPanels'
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
// The membership that grants this page is a CivicPanelMembership on the
// office's panel, read from the caller's panel list.
//
// The switcher is the way back. A person can be a resident of one office and a
// candidate, an official or a volunteer somewhere else, so the shell renders
// `ResidentOrgSwitcher` with the real organizations the account also holds. A
// resident-only account holds none, so the switcher renders nothing at all.
export default async function ResidentPage({
  params,
}: PageProps<'/resident/[officeSlug]'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  const { userId } = await auth()
  if (!userId) {
    redirect(
      `/login?redirect_url=${encodeURIComponent(`/resident/${officeSlug}`)}`,
    )
  }

  const [panels, organizations] = await Promise.all([
    getCurrentUserResidentPanels(),
    getCurrentUserOrganizations(),
  ])
  const panel = panels.find((p) => p.officeSlug === officeSlug)
  // Not signed up with this office (a resident of another panel, or a stranger)
  // goes back to the office's own sign-up page rather than seeing a shell they
  // have no seat behind.
  if (!panel) {
    redirect(`/join/${encodeURIComponent(officeSlug)}`)
  }

  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)

  // The panel closed for new sign-ups after this person joined (the panel was
  // stopped, or the office's rollout flag went dark). Their seat is still real,
  // so the shell renders with what it already knows rather than 404ing the one
  // page this account has.
  return (
    <ResidentShell
      officeName={lookup?.office?.officeName ?? panel.officeName}
      officialName={lookup?.office?.officialName ?? panel.officialName}
      officialAvatarUrl={
        lookup?.office?.officialAvatarUrl ?? panel.officialAvatarUrl
      }
      organizations={organizations}
    />
  )
}
