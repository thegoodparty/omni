import { AuthenticateWithRedirectCallback } from '@clerk/nextjs'

// Landing route for Clerk's Google OAuth handshake started from the resident
// sign-up form. Clerk only loads this page when the flow needs another step; a
// sign-up that completes outright goes straight to the `redirectUrlComplete`
// the form passed, which is the office's own done page.
//
// Both outcomes are pinned to the office in the path, so a Google account that
// already exists signs in and still lands on that office's sign-up rather than
// on a personal dashboard.
export default async function JoinSSOCallback({
  params,
}: PageProps<'/join/[officeSlug]/sso-callback'>): Promise<React.JSX.Element> {
  const { officeSlug } = await params
  const done = `/join/${encodeURIComponent(officeSlug)}/done`

  return (
    <div className="flex min-h-[calc(100vh-64px)] items-center justify-center">
      <AuthenticateWithRedirectCallback
        signUpForceRedirectUrl={done}
        signInForceRedirectUrl={done}
      />
    </div>
  )
}
