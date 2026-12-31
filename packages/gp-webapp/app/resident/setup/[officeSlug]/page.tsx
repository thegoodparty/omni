import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import type { ResidentJoinLookupResponse } from '@goodparty_org/contracts'
import { unAuthFetch } from 'gpApi/unAuthFetch'
import { serverRequest } from 'gpApi/server-request'
import { getCurrentUserResidentPanels } from 'helpers/getCurrentUserResidentPanels'
import pageMetaData from 'helpers/metadataHelper'
import ResidentSetup from './ResidentSetup'
import ResidentFrame from 'app/join/ResidentFrame'

const meta = pageMetaData({
  title: 'Where do you live? | GoodParty.org',
  description:
    'Tell your elected official which part of the district you live in.',
  slug: '/resident',
})

// Unlisted, like every resident surface.
export const metadata = { ...meta, robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// A resident's onboarding for one office, and the only resident page that
// writes anything. It is authenticated by being under `/resident`, which is not
// in `PUBLIC_PATH_PREFIXES` — the middleware bounces a visitor with no session
// to sign in and back. The page then checks the two things the middleware
// cannot: the office is still open to sign-up, and this account actually holds
// a civic panel seat on it. Either failure is a 404, because a page that would
// refuse to save anything must not say whether the office exists.
//
// The steps live here rather than in the URL because they are one task with one
// answer each: a phone number Clerk verifies, where the resident lives, and
// which person in the voter file they are. `ResidentSetup` holds the steps,
// and the page only decides where to start.
//
// A phone number not verified on this account is the first gate. Nothing below
// it can be corroborated without one, and the address step asks the resident to
// agree to be contacted, which is a promise worth nothing at a number nobody
// proved they hold. `phone.verifiedAt` non-null is the read: gp-api only records
// a stamped row for a number Clerk answered `verified` for.
//
// The gate after that is an address AND consent for THIS office. Consent is
// usually given on the join form, so a new resident owes only the address. The
// address is a fact about the person and is stored once, but consent is an
// agreement with one office: a resident who joined a second office without the
// join form has a profile already, and must still be asked to agree to the
// second one. The form is pre-filled with the address they already gave, so the
// only new answer is the consent.
//
// A resident who has verified their phone, saved an address AND given consent
// for this office starts at the match step instead, which is the answer to the question consent
// unlocks. That step asks the match endpoint, which replies `settled` to a
// resident who already answered anywhere and forwards them on to their shell,
// so this page never has to read `residentPersonId` to know whether a question
// is left.
//
// A profile read that FAILS is not the same as one that returns nothing. The
// write is an upsert, so rendering the empty form at somebody who already
// answered would silently replace their address and re-stamp their consent. A
// failed read therefore shows an error and no form, which is the one exit that
// cannot overwrite anything.
export default async function ResidentSetupPage({
  params,
}: PageProps<'/resident/setup/[officeSlug]'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  const { userId } = await auth()
  if (!userId) {
    redirect(
      `/login?redirect_url=${encodeURIComponent(`/resident/setup/${officeSlug}`)}`,
    )
  }

  const lookup = await unAuthFetch<ResidentJoinLookupResponse>(
    '/resident-join',
    { officeSlug },
    0,
  ).catch(() => null)
  const office = lookup?.office
  if (!office) notFound()

  const panels = await getCurrentUserResidentPanels()
  // Somebody who does not hold a civic panel seat on this office has no
  // onboarding to do here: a manager, a volunteer, the office's own owner and a
  // stranger all get the same 404. There is nowhere useful to send them, and a
  // 404 is what the profile route answers the same caller.
  if (!panels.some((p) => p.officeSlug === officeSlug)) notFound()

  const frameOffice = {
    officialName: office.officialName,
    officeName: office.officeName,
    officialAvatarUrl: office.officialAvatarUrl,
    place: office.place,
  }

  const existing = await serverRequest(
    'GET /v1/resident-join/profile',
    { officeSlug },
    { ignoreResponseError: true },
  )
  if (!existing.ok) {
    return (
      <ResidentFrame office={frameOffice} header="slim">
        <h1 className="text-2xl font-semibold text-foreground">
          Where do you live?
        </h1>
        <p role="alert" className="text-sm text-destructive">
          We couldn&rsquo;t load what you saved. Refresh the page to try again.
        </p>
      </ResidentFrame>
    )
  }
  const profile = existing.data.profile
  const phoneVerified = existing.data.phone?.verifiedAt != null
  const needsConsent = existing.data.consentAcceptedAt == null
  const initialStep = !phoneVerified ? 1 : !profile || needsConsent ? 2 : 3

  return (
    <ResidentSetup
      officeSlug={officeSlug}
      officeName={office.officeName ?? 'your elected official'}
      office={frameOffice}
      initialAddress={profile}
      needsConsent={needsConsent}
      initialStep={initialStep}
    />
  )
}
