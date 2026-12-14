import { AuthenticateWithRedirectCallback } from '@clerk/nextjs'
import { joinPath } from '../../paths'

// Landing route for Clerk's Google OAuth handshake started from the resident
// sign-up form. Clerk only loads this page when the flow needs another step; a
// sign-up that completes outright goes straight back to the office's landing
// page, which the form passed as `redirectUrlComplete`.
//
// Both outcomes are pinned to the office in the path, so a Google account that
// already exists signs in and still lands on that office's page rather than on
// a personal dashboard. The page there picks up the join this tab marked
// pending; nothing about joining is carried in the URL.
export default async function JoinSSOCallback({
  params,
}: PageProps<'/join/[officeSlug]/sso-callback'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  const done = joinPath(officeSlug)

  return (
    <div className="flex min-h-[calc(100vh-64px)] items-center justify-center">
      <AuthenticateWithRedirectCallback
        signUpForceRedirectUrl={done}
        signInForceRedirectUrl={done}
      />
    </div>
  )
}
