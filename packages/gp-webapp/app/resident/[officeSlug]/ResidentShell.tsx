import Link from 'next/link'
import type { Organization } from 'gpApi/api-endpoints'
import { Button, GoodPartyOrgLogoWordmark } from '@styleguide'
import { ResidentOrgSwitcher } from '@shared/organization-picker'
import SignOutLink from './SignOutLink'

// The resident shell: a wordmark, the org switcher (only for a person who holds
// more than one organization) and a sign-out, then one card naming the office
// they signed up with. Deliberately small — a resident has no tasks, no billing
// and no data here, and anything resembling a dashboard would promise work this
// account cannot do. The switcher is the exception: it is not resident product,
// it is the way back to the campaign, office or volunteer seat the same person
// may already have.
export default function ResidentShell({
  officeName,
  officialName,
  organizations,
  activeSlug,
}: {
  officeName: string | null
  officialName: string | null
  organizations: Organization[]
  activeSlug: string
}): React.JSX.Element {
  const office = officeName ?? 'your elected official'
  const official = officialName ?? 'Your elected official'

  return (
    <div className="flex min-h-[calc(100vh-64px)] flex-col bg-white">
      <header className="flex items-center justify-between border-b border-border px-6 py-4">
        <Link href="/">
          <GoodPartyOrgLogoWordmark className="h-7" />
        </Link>
        <div className="flex items-center gap-2">
          <ResidentOrgSwitcher
            organizations={organizations}
            activeSlug={activeSlug}
          />
          <SignOutLink />
        </div>
      </header>

      <main className="flex flex-1 items-start justify-center px-6 py-12">
        <div className="flex w-full max-w-[560px] flex-col gap-4">
          <h1 className="text-[28px] leading-9 font-semibold text-base-foreground font-outfit">
            You&rsquo;re signed up with {official}
          </h1>
          <p className="text-base leading-6 text-muted-foreground">
            {official} represents {office}, and will be in touch here when
            there&rsquo;s something to share.
          </p>
          <p className="text-sm leading-5 text-muted-foreground">
            Nothing to do right now. You can close this page, or{' '}
            <Link href="/" className="underline">
              learn more about GoodParty.org
            </Link>
            .
          </p>
          <div>
            <Button asChild variant="outline">
              <Link href="/">Done</Link>
            </Button>
          </div>
        </div>
      </main>
    </div>
  )
}
